import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { buildDocument } from './convert-document';
import {
  convertFile,
  decodeText,
  detectFileKind,
  escapeHtml,
  formatBytes,
  joinTextItems,
  prefersLandscape,
  readExport,
  SUPPORTED_TYPES,
} from './convert-pipeline';

function textFile(content: string, name: string, type = 'text/plain'): File {
  return new File([content], name, { type });
}

function bytesFile(bytes: number[], name: string, type = ''): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

describe('detectFileKind', () => {
  it('maps extensions to kinds', () => {
    expect(detectFileKind('README.md')).toBe('markdown');
    expect(detectFileKind('report.DOCX'.toLowerCase())).toBe('docx');
    expect(detectFileKind('data.csv')).toBe('csv');
    expect(detectFileKind('data.tsv')).toBe('tsv');
    expect(detectFileKind('book.xlsx')).toBe('xlsx');
    expect(detectFileKind('book.xlsm')).toBe('xlsx');
    expect(detectFileKind('config.json')).toBe('json');
    expect(detectFileKind('main.ts')).toBe('text');
    expect(detectFileKind('notes.txt')).toBe('text');
    expect(detectFileKind('index.html')).toBe('html');
    expect(detectFileKind('logo.svg')).toBe('svg');
    expect(detectFileKind('photo.png')).toBe('image');
    expect(detectFileKind('paper.pdf')).toBe('pdf');
  });

  it('falls back to the MIME type', () => {
    expect(detectFileKind('upload', 'application/pdf')).toBe('pdf');
    expect(detectFileKind('upload', 'image/png')).toBe('image');
    expect(detectFileKind('upload', 'text/csv')).toBe('text');
    expect(detectFileKind('upload', 'application/json')).toBe('json');
  });

  it('rejects unknown files with the supported list', () => {
    expect(() => detectFileKind('movie.mp4', 'video/mp4')).toThrow(/不支持的文件类型/);
    try {
      detectFileKind('old.doc', 'application/msword');
      expect.unreachable();
    } catch (error) {
      expect(error instanceof Error && error.message).toContain('当前支持');
    }
  });

  it('tells users how to handle formats that only exist server-side', () => {
    expect(() => detectFileKind('old.doc', 'application/msword')).toThrow(/另存为 \.docx/);
    expect(() => detectFileKind('old.xls', 'application/vnd.ms-excel')).toThrow(/另存为 \.xlsx/);
    expect(() => detectFileKind('deck.pptx')).toThrow(/导出为 PDF/);
  });
});

describe('decodeText', () => {
  it('reads ASCII and UTF-8, stripping the byte order mark', () => {
    expect(decodeText(new Uint8Array([0x61, 0x62]))).toBe('ab');
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0xe4, 0xb8, 0xad]))).toBe('中');
  });

  it('falls back to GBK for Excel CSV exports from Chinese Windows', () => {
    // 姓名,分数 in GBK; the bytes are not valid UTF-8.
    expect(decodeText(new Uint8Array([0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xb7, 0xd6, 0xca, 0xfd]))).toBe(
      '姓名,分数',
    );
  });

  it('honors UTF-16 byte order marks from Notepad exports', () => {
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65]))).toBe('中文');
    expect(decodeText(new Uint8Array([0xfe, 0xff, 0x4e, 0x2d, 0x65, 0x87]))).toBe('中文');
  });
});

describe('joinTextItems', () => {
  const textItem = (str: string, x: number, width: number, hasEOL = false): TextItem => ({
    str,
    dir: 'ltr',
    transform: [10, 0, 0, 10, x, 0],
    width,
    height: 10,
    fontName: 'serif',
    hasEOL,
  });

  it('keeps Latin words apart when the gap is a word space', () => {
    expect(joinTextItems([textItem('Hello', 0, 25), textItem('world', 32, 25)])).toBe(
      'Hello world',
    );
  });

  it('does not insert spaces between adjacent CJK glyphs', () => {
    expect(joinTextItems([textItem('转', 0, 10), textItem('换', 10, 10)])).toBe('转换');
  });

  it('turns end-of-line markers into newlines', () => {
    expect(joinTextItems([textItem('one', 0, 15, true), textItem('two', 0, 15, true)])).toBe(
      'one\ntwo\n',
    );
  });
});

describe('prefersLandscape', () => {
  it('only flips wide tables', () => {
    expect(prefersLandscape(undefined)).toBe(false);
    expect(prefersLandscape(8)).toBe(false);
    expect(prefersLandscape(9)).toBe(true);
  });
});

describe('readExport', () => {
  // Regression guard: PapaParse is `module.exports = Papa`, so the production
  // bundle only exposes `default` while Vite's dev server and Node expose
  // detected named exports. CSV conversion broke in production when only the
  // named form was read.
  const parse = () => 'parsed';

  it('reads the named export exposed by the dev server and Node', () => {
    expect(readExport<typeof parse>({ parse }, 'parse')).toBe(parse);
  });

  it('falls back to the CommonJS default exposed by the production bundle', () => {
    expect(readExport<typeof parse>({ default: { parse } }, 'parse')).toBe(parse);
  });

  it('returns undefined for a missing export instead of throwing', () => {
    expect(readExport({ default: {} }, 'parse')).toBeUndefined();
    expect(readExport({}, 'parse')).toBeUndefined();
    expect(readExport(undefined, 'parse')).toBeUndefined();
  });

  it('is what the CSV converter uses, so both module shapes convert alike', async () => {
    const Papa = await import('papaparse');
    const viaHelper = readExport<typeof Papa.parse>(Papa, 'parse');
    if (!viaHelper) throw new Error('parse export was not found');
    expect(viaHelper('a,b\n1,2', {}).data).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });
});

describe('convertFile', () => {
  it('converts markdown with GFM tables and strips scripts', async () => {
    const source = [
      '# 标题',
      '',
      '**加粗**与`代码`',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '<script>alert(1)</script>',
      '',
      '<img src="x.png" onerror="alert(2)">',
    ].join('\n');
    const result = await convertFile(textFile(source, 'sample.md', 'text/markdown'));
    expect(result.kind).toBe('markdown');
    expect(result.title).toBe('sample');
    expect(result.bodyHtml).toContain('<h1>标题</h1>');
    expect(result.bodyHtml).toContain('<strong>加粗</strong>');
    expect(result.bodyHtml).toContain('<table>');
    expect(result.bodyHtml).toContain('<img src="x.png"');
    expect(result.bodyHtml).not.toContain('<script');
    expect(result.bodyHtml).not.toContain('onerror');
  });

  it('converts CSV into a table with a header row', async () => {
    const result = await convertFile(
      textFile('姓名,分数\n张三,95\n李四,88', 'scores.csv', 'text/csv'),
    );
    expect(result.kind).toBe('csv');
    expect(result.bodyHtml).toContain('<thead>');
    expect(result.bodyHtml).toContain('<th>姓名</th>');
    expect(result.bodyHtml).toContain('<td>张三</td>');
    expect(result.bodyHtml).toContain('<td>95</td>');
  });

  it('converts TSV with tab delimiters', async () => {
    const result = await convertFile(
      textFile('a\tb\n1\t2', 'data.tsv', 'text/tab-separated-values'),
    );
    expect(result.kind).toBe('tsv');
    expect(result.bodyHtml).toContain('<th>a</th>');
    expect(result.bodyHtml).toContain('<td>2</td>');
  });

  it('decodes a GBK CSV exported by Excel on Chinese Windows', async () => {
    // "姓名,分数\n张三,95" in GBK
    const result = await convertFile(
      bytesFile(
        [
          0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xb7, 0xd6, 0xca, 0xfd, 0x0a, 0xd5, 0xc5, 0xc8, 0xfd, 0x2c,
          0x39, 0x35,
        ],
        'gbk.csv',
      ),
    );
    expect(result.kind).toBe('csv');
    expect(result.bodyHtml).toContain('<th>姓名</th>');
    expect(result.bodyHtml).toContain('<td>张三</td>');
    expect(result.bodyHtml).toContain('<td>95</td>');
  });

  it('decodes UTF-16 text files', async () => {
    // "中文" saved by Notepad as UTF-16 LE with a byte order mark
    const result = await convertFile(
      bytesFile([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65], 'notes-utf16.txt', 'text/plain'),
    );
    expect(result.kind).toBe('text');
    expect(result.bodyHtml).toContain('中文');
  });

  it('reports the widest table so the document can pick an orientation', async () => {
    const narrow = await convertFile(textFile('a,b\n1,2', 'two.csv', 'text/csv'));
    expect(narrow.columns).toBe(2);
    const wide = await convertFile(
      textFile('1,2,3,4,5,6,7,8,9,10\nx,x,x,x,x,x,x,x,x,x', 'wide.csv', 'text/csv'),
    );
    expect(wide.columns).toBe(10);
    expect(prefersLandscape(wide.columns)).toBe(true);
  });

  it('formats JSON into a pre block', async () => {
    const result = await convertFile(
      textFile('{"b":1,"a":[2,3]}', 'data.json', 'application/json'),
    );
    expect(result.kind).toBe('json');
    expect(result.bodyHtml).toContain('<pre class="code">');
    expect(result.bodyHtml).toContain('&quot;a&quot;: [');
  });

  it('reports invalid JSON with a parse error', async () => {
    await expect(convertFile(textFile('{oops', 'bad.json', 'application/json'))).rejects.toThrow(
      /JSON 解析失败/,
    );
  });

  it('escapes plain text content', async () => {
    const result = await convertFile(textFile('<b>not bold</b> & more', 'log.txt'));
    expect(result.kind).toBe('text');
    expect(result.bodyHtml).toContain('&lt;b&gt;not bold&lt;/b&gt; &amp; more');
    expect(result.bodyHtml).not.toContain('<b>');
  });

  it('converts HTML sources through DOMParser and strips scripts', async () => {
    const source =
      '<html><body><h1>Hi</h1><script>alert(1)</script><p onclick="x()">p</p></body></html>';
    const result = await convertFile(textFile(source, 'page.html', 'text/html'));
    expect(result.kind).toBe('html');
    expect(result.bodyHtml).toContain('<h1>Hi</h1>');
    expect(result.bodyHtml).toContain('<p>p</p>');
    expect(result.bodyHtml).not.toContain('<script');
    expect(result.bodyHtml).not.toContain('onclick');
    expect(result.warnings.join(' ')).toContain('脚本');
  });

  it('keeps the inline styles of an HTML source and drops the unsafe parts', async () => {
    const source = [
      '<!doctype html><html><head><title>报表</title>',
      '<style>h1 { color: red; }</style>',
      '<link rel="stylesheet" href="theme.css">',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
      '<base href="https://evil.example/">',
      '</head><body class="report"><h1>季度数据</h1>',
      '<iframe src="https://evil.example"></iframe><object data="x"></object>',
      '<script>alert(1)</script></body></html>',
    ].join('');
    const result = await convertFile(textFile(source, 'report.html', 'text/html'));
    expect(result.headHtml).toContain('<style>h1 { color: red; }</style>');
    expect(result.bodyHtml).toContain('<h1>季度数据</h1>');
    for (const unsafe of ['<script', '<iframe', '<object', '<link', '<meta', '<base', 'evil']) {
      expect(`${result.headHtml ?? ''}${result.bodyHtml}`).not.toContain(unsafe);
    }
  });

  it('embeds images as data URLs', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const file = new File([bytes], 'dot.png', { type: 'image/png' });
    const result = await convertFile(file);
    expect(result.kind).toBe('image');
    expect(result.bodyHtml).toContain('<img src="data:image/png;base64,');
    expect(result.bodyHtml).toContain('dot.png');
  });

  it('converts a real xlsx workbook with multiple sheets', async () => {
    const { Workbook } = await import('exceljs');
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('成绩');
    sheet.addRow(['姓名', '分数']);
    sheet.addRow(['张三', 95]);
    const empty = workbook.addWorksheet('空表');
    void empty;
    const buffer = await workbook.xlsx.writeBuffer();
    const file = new File([buffer], 'grade.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const result = await convertFile(file);
    expect(result.kind).toBe('xlsx');
    expect(result.bodyHtml).toContain('<h2>成绩</h2>');
    expect(result.bodyHtml).toContain('<th>姓名</th>');
    expect(result.bodyHtml).toContain('<td>95</td>');
    expect(result.warnings.join(' ')).toContain('公式');
  });

  it('converts a minimal real docx document via mammoth', async () => {
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file(
      '[Content_Types].xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>',
    );
    zip.file(
      '_rels/.rels',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    );
    zip.file(
      'word/document.xml',
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        '<w:p><w:r><w:t>Hello 转换器</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>' +
        '</w:body></w:document>',
    );
    const buffer = await zip.generateAsync({ type: 'arraybuffer' });
    const file = new File([buffer], 'sample.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    const result = await convertFile(file);
    expect(result.kind).toBe('docx');
    expect(result.bodyHtml).toContain('<p>Hello 转换器</p>');
    expect(result.bodyHtml).toContain('<p>Second paragraph</p>');
    expect(result.warnings.join(' ')).toContain('语义');
  });

  it('fails gracefully on a broken docx archive', async () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'broken.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await expect(convertFile(file)).rejects.toThrow();
  });
});

describe('buildDocument', () => {
  it('wraps a conversion result into a standalone document', () => {
    const document = buildDocument({
      kind: 'markdown',
      title: '示例 & 演示',
      fileName: '示例 & 演示.md',
      byteSize: 2048,
      bodyHtml: '<h1>示例 & 演示</h1>',
      warnings: ['仅示意'],
    });
    expect(document).toContain('<!doctype html>');
    expect(document).toContain('<meta charset="utf-8">');
    expect(document).toContain('<title>示例 &amp; 演示</title>');
    expect(document).toContain('示例 &amp; 演示.md');
    expect(document).toContain('2.0 KB');
    expect(document).toContain('@page');
    expect(document).toContain('仅示意');
    expect(document).toContain('<main><h1>示例 & 演示</h1></main>');
  });

  it('places source styles after the base styles and picks the page orientation', () => {
    const base = {
      kind: 'csv' as const,
      title: 't',
      fileName: 't.csv',
      byteSize: 10,
      bodyHtml: '<table></table>',
      warnings: [],
    };
    const portrait = buildDocument(base);
    expect(portrait).toContain('size: A4 portrait');
    expect(portrait).not.toContain('size: A4 landscape');

    const landscape = buildDocument({ ...base, columns: 12 });
    expect(landscape).toContain('size: A4 landscape');

    const styled = buildDocument({ ...base, headHtml: '<style>h1 { color: red; }</style>' });
    const baseStyleAt = styled.indexOf('.doc-header');
    const sourceStyleAt = styled.indexOf('h1 { color: red; }');
    expect(baseStyleAt).toBeGreaterThan(-1);
    expect(sourceStyleAt).toBeGreaterThan(baseStyleAt);
  });

  it('uses 2px borders on the 8/4/2 grid, never 1px hairlines', () => {
    const document = buildDocument({
      kind: 'text',
      title: 't',
      fileName: 't.txt',
      byteSize: 10,
      bodyHtml: '<pre class="code">x</pre>',
      warnings: [],
    });
    expect(document).not.toMatch(/\b1px\b|\b3px\b/);
    expect(document).not.toContain('1px solid');
    expect(document).toContain('border: 2px solid');
    expect(document).toContain('border-bottom: 2px solid');
  });

  it('prints images as block-level boxes so long ones start on the first page', () => {
    // Regression guard: an inline image is pushed whole to the next page,
    // leaving the first page with nothing but the document header.
    const document = buildDocument({
      kind: 'image',
      title: 't',
      fileName: 't.png',
      byteSize: 10,
      bodyHtml: '<figure class="media"><img src="data:image/png;base64,AA==" /></figure>',
      warnings: [],
    });
    expect(document).toContain('figure.media img { display: block;');
  });
});

describe('helpers', () => {
  it('escapes HTML control characters', () => {
    expect(escapeHtml('<a href="x">&\'')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;');
  });

  it('formats byte sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('lists supported types for the UI table', () => {
    expect(SUPPORTED_TYPES.length).toBeGreaterThanOrEqual(10);
    for (const type of SUPPORTED_TYPES) {
      expect(type.extensions).toMatch(/^\./);
      expect(type.engine.length).toBeGreaterThan(0);
    }
  });
});
