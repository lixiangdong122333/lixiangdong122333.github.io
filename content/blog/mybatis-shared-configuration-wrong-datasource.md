---
title: 'Mapper 绑对了，SQL 却走错了库：一次读写分离下的只读写入排障实录'
slug: 'mybatis-shared-configuration-wrong-datasource'
excerpt: '两个数据源、两个 SqlSessionFactory、一个按名字绑得明明白白的 Mapper，INSERT 却落到了只读库上。本地用两个 Postgres 做对照实验，最后定位到一个被两个工厂共用的 Configuration 对象。'
publishedAt: '2026-12-28'
tags: ['MyBatis', 'Spring Boot', '读写分离', 'PostgreSQL', '排障']
category: '服务工程'
featured: false
draft: false
---

# Mapper 绑对了，SQL 却走错了库：一次读写分离下的只读写入排障实录

Stage 上有一个 Kafka 消费者，职责很单纯：收到一条消息，往 PostgreSQL 写一条记录。

某天它开始报错，而且是不停地报：

```text
ERROR: cannot execute INSERT in a read-only transaction
```

`read-only transaction` 是 PostgreSQL 在只读副本上拒绝写入时的报错。也就是说，这条 INSERT 被送到了一个只读库上。

奇怪的是，这个服务已经这样运行了很长时间。代码没有变更，部署没有变更，数据源的配置也没有变更，前一天还能正常写入，第二天就开始失败。

这个服务配置了两个数据源，一个 reader，一个 writer。负责写入的 Mapper 按包路径归在 writer 那一组，数据源配置里 writer 的地址也没有错。一个归属明确的 Mapper，一条语法正确的 INSERT，却拿到了只读连接。

先说结论，后面再讲是怎么查到的。写入其实一直落在 reader 上，这个缺陷从部署时就存在。它之前没有暴露，是因为 reader 当时并不是真正只读的：它对外叫读库，实际上仍接受写入，INSERT 落到读库也能成功。最近 DBA 在排查安全风险时发现了这一点，把读库调整为真正只读。从那一刻起，同样的代码、同样的配置，开始报只读错误。

代码里的缺陷和数据库权限上的宽松，一个存在了很久，一个刚刚被修正。出问题的是前者，触发它的是后者。

重试间隔是 500 毫秒，没有上限。每条消息都重复同一条错误，分区被占住，消息一直得不到确认。

## 两个数据源是怎么接进来的

先看结构。这是 Spring Boot 里常见的多数据源写法：

```text
reader DataSource ──▶ SqlSessionFactory(reader) ──▶ SqlSessionTemplate ──▶ …mapper.reader
writer DataSource ──▶ SqlSessionFactory(writer) ──▶ SqlSessionTemplate ──▶ …mapper.writer
```

每个数据源对应一个 `SqlSessionFactoryBean`，再为每个工厂包一个 `SqlSessionTemplate`，最后由 `@MapperScan` 按包路径把 Mapper 接口注册到指定的 template 上。

报错栈里的调用是 `TraceWriterMapper.insertTrace`，包路径以 `.mapper.primary.writer` 结尾。无论从包名还是从类名看，它都属于 writer 那一组。

于是有两个最直接的怀疑。

第一个是 `@MapperScan` 没有指定 `sqlSessionTemplateRef`，或者指定的名字和实际的 bean 对不上，导致 Mapper 被注册到了默认的工厂。

第二个是这个环境的 writer 配置里多了一个 `mapperLocations`，怀疑它改变了 Mapper XML 的加载方式，进而影响了语句归属。

这两个怀疑都只能靠运行结果来区分。

## 在本地搭出同样的条件

这个问题适合本地复现：它的触发条件只有一条消息和一个只读库，不依赖数据量和并发。

用 Docker 起三个容器：

- 只读库，端口 55432。应用账号只授予 `SELECT`，用来模拟只读副本；
- 可写库，端口 55433。应用账号有正常的读写权限；
- Kafka，用来注入一条触发写入的消息。

两个库的表结构相同。这样只要看 INSERT 落在哪个端口，就知道它走了哪个数据源。

先跑 Stage 上出问题的那个镜像版本，配置照搬。注入一条消息：

```text
ERROR: permission denied for table myaccount_trace
```

报错文案和 Stage 上不同。Stage 的只读库是在事务层面拒绝写入，本地是用账号权限模拟只读，拒绝发生在权限层面。但失败的是同一个动作：INSERT 用了一个不允许写入的连接。重试间隔同样是 500 毫秒。

复现成功。

## 排除配置

既然怀疑 `mapperLocations`，就把它去掉再跑一次。

结果相同，INSERT 仍然落在只读库上。

这说明问题不在配置，而在代码本身。把同一份配置交给另一个版本的代码，结果会不会不同？恰好有对照：这个服务有多个部署版本，出自同一份代码的不同分支，其中一个版本在 Stage 上写入是正常的。

把正常版本的原版镜像放进本地，配置照搬它自己环境的。这一次 INSERT 落在可写库，日志里有 `Updates: 1`，没有重试。

同一个环境，同一类配置，一个版本失败，另一个版本成功。

| 运行的版本   | 配置                   | 结果                             |
| ------------ | ---------------------- | -------------------------------- |
| 出问题的版本 | 照搬原环境配置         | INSERT 落到只读库，每 500ms 重试 |
| 出问题的版本 | 去掉 `mapperLocations` | 同上                             |
| 正常的版本   | 照搬原环境配置         | INSERT 写入可写库，`Updates: 1`  |

到这里，范围已经缩小到两个版本之间的代码差异。但在比较代码之前，先把运行时的事实量出来。

## 探针：工厂里到底是什么

在出问题的版本里加一段启动后执行的探针，从 Spring 容器里取出两个 `SqlSessionFactory`，检查三件事：

```java
Configuration readerConfig = readerFactory.getConfiguration();
Configuration writerConfig = writerFactory.getConfiguration();
// 1. 两个 Configuration 是否为同一对象
System.out.println(readerConfig == writerConfig);
// 2. writer 工厂的 Environment 里是哪个数据源
System.out.println(writerConfig.getEnvironment().getDataSource());
// 3. writer 工厂实际打开的连接指向哪里
System.out.println(writerConfig.getEnvironment().getDataSource().getConnection().getMetaData().getURL());
```

结果：

| 检查项                                    | 结果                                 |
| ----------------------------------------- | ------------------------------------ |
| 两个工厂的 `Configuration` 是否为同一对象 | `true`                               |
| writer 工厂的 `Environment` 里的数据源    | reader                               |
| writer 工厂实际打开的连接                 | 只读库（55432），应为可写库（55433） |

第一行解释了后两行。

## MyBatis 的工厂里装着什么

MyBatis 的 `SqlSessionFactory` 持有一个 `Configuration` 对象。这个对象里装着一次会话所需要的全部东西：Mapper 的解析结果、SQL 语句、结果映射、类型别名、插件，以及一个 `Environment`。`Environment` 只有两个字段，`DataSource` 和 `TransactionFactory`。

一个 Mapper 最终用哪个数据源，是由它所属工厂的 `Configuration.environment.dataSource` 决定的。`@MapperScan` 和 `sqlSessionTemplateRef` 决定的是这个 Mapper 归哪个工厂管，管不到工厂内部的 `Environment`。

出问题的版本里，两个工厂的 `Configuration` 是同一个对象。MyBatis-Spring 的 `SqlSessionFactoryBean` 在构建工厂时有这样的行为：如果传进来的 `Configuration` 已经带有 `Environment`，就不再给它设置新的。

于是过程是这样的：

1. reader 工厂先构建。此时 `Configuration` 里没有 `Environment`，`SqlSessionFactoryBean` 把 reader 的数据源和事务工厂装进去。
2. writer 工厂随后构建。它拿到的 `Configuration` 就是同一个对象，里面已经有 `Environment` 了。`SqlSessionFactoryBean` 不做覆盖。
3. writer 工厂建成，它的 `Environment` 仍然是 reader 的。

writer 的 Mapper 确实注册在 writer 工厂下，第一个怀疑可以排除。但 writer 工厂的 `Configuration` 是 reader 的，所以这些 Mapper 执行时拿到的连接全部来自 reader。

## 差异在一行代码上

两个版本构建工厂的代码，差别只有一处。

出问题的版本：

```java
if (mybatisProperties.getConfiguration() != null) {
    bean.setConfiguration(mybatisProperties.getConfiguration());
}
```

正常的版本：

```java
if (mybatisProperties.getConfiguration() != null) {
    bean.setConfiguration(copyConfiguration(mybatisProperties.getConfiguration()));
}
```

`mybatisProperties.getConfiguration()` 返回的是 `MybatisProperties` 持有的那个 `Configuration` 实例。在 Spring Boot 的自动配置下，它是绑定 `mybatis.configuration` 前缀配置的全局对象，对所有 `SqlSessionFactoryBean` 来说是同一个。把它原样交给每一个工厂，就是让所有工厂共用一份 `Configuration`。

`copyConfiguration` 为每个工厂复制出一份独立的 `Configuration`，保留全局的设置项，但各写各的 `Environment`。

只补上这一处改动，重新构建镜像，配置仍然使用出问题的那份原始配置。再注入一条消息，INSERT 写入可写库，没有重试。

这个修复是 7 月提交的，只合进了其中一个分支。出问题的版本从更早的基线拉出，没有包含它。包含修复的那个版本，writer 工厂有自己的 `Configuration`，INSERT 一直落在主库上，所以读库权限收紧对它没有任何影响。

## 为什么它之前一直能用

现在可以把开头的问题回答完整了。

这个版本的写入从部署那天起就落在读库上。它能正常工作，是因为读库当时并不是真正只读：INSERT 发到读库，读库接受了，日志里同样是 `Updates: 1`，从应用这边看不出任何异常。

也就是说，读写分离在这个版本上只做到了"配置了两个数据源"，没有做到"写走主库"。它靠的是读库恰好可写。

DBA 在排查安全风险时发现读库仍可写入，把它调整为真正只读。这个修正没有问题，读库从此只承担读取。但它同时让应用里那个一直存在的缺陷失去了掩护：INSERT 还发到读库，读库开始拒绝，应用开始重试，而重试改变不了数据源。

类似的顺序并不少见：一侧的缺陷长期被另一侧的宽松配置掩盖，等到有人收紧配置，故障出现在收紧的那一天，看起来像是收紧引起的。

## 小结

**Mapper 归属和数据源是两层。** 检查读写分离的绑定时，`@MapperScan` 的 `sqlSessionTemplateRef` 只能证明 Mapper 归哪个工厂。数据源在工厂内部 `Configuration.environment.dataSource` 里，要单独检查。

**先做对照，再读代码。** `setConfiguration(mybatisProperties.getConfiguration())` 这一行单独看并没有明显的错误。先排除配置和 Mapper 归属，再用正常版本做对照，把范围压缩到一处差异之后，这一行才会成为注意的对象。

**共享的全局配置对象不能直接交给多个工厂。** 只要一个应用里有两个以上的 `SqlSessionFactory`，而它们从同一个 `MybatisProperties` 取 `Configuration`，就会出现先构建的工厂替所有工厂决定数据源的情况。每个工厂持有一份副本是最直接的修法。

**修复需要到达所有分支。** 多数据源的配置代码在这些分支之间是复制来的，缺陷也是。修复只进了其中一条分支，另一条从旧基线拉出时把它留下了。这类问题在编译期和启动时都不会暴露，查询也完全正常，只有写入会失败。

**"能用"需要解释。** 读库并非真正只读的时候，写落到读库上也是成功的。判断读写分离是否真的生效，不能只看写入有没有报错，要在读库真正拒绝写入的条件下验证一次。本地的只读账号就是在补这个条件。
