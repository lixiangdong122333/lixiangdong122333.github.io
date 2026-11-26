/**
 * Shared file conversion pipeline used by the "Anything to HTML" and
 * "Anything to PDF" lab tools. Every source format is normalized into a
 * sanitized HTML fragment; the tools then either wrap it for download or
 * hand it to the browser's native print dialog.
 *
 * All heavy libraries (marked, mammoth, ExcelJS, PapaParse, pdf.js,
 * DOMPurify) are loaded through dynamic imports so they never land in the
 * initial page bundle, and the whole pipeline only runs in the browser in
 * response to user interaction.
 */

import type { CellValue, Worksheet } from 'exceljs';
import type { TextItem, TextMarkedContent } from 'pdfjs-dist/types/src/display/api';

export type FileKind =
  'markdown' | 'docx' | 'xlsx' | 'csv' | 'tsv' | 'json' | 'text' | 'html' | 'svg' | 'image' | 'pdf';

export interface ConversionResult {
  kind: FileKind;
  title: string;
  fileName: string;
  byteSize: number;
  /** Sanitized HTML fragment rendered inside `<main>`. */
  bodyHtml: string;
  /** Sanitized `<style>` elements taken from an HTML source document. */
  headHtml?: string;
  /** Widest table in the output; tables with many columns print in landscape. */
  columns?: number;
  warnings: string[];
}

interface Converted {
  html: string;
  warnings?: string[];
  headHtml?: string;
  columns?: number;
}

export interface SupportedType {
  kind: FileKind;
  label: string;
  extensions: string;
  engine: string;
  note: string;
}

export const SUPPORTED_TYPES: SupportedType[] = [
  {
    kind: 'markdown',
    label: 'Markdown',
    extensions: '.md .markdown .mdx',
    engine: 'marked（GFM）',
    note: '表格、任务列表等 GFM 语法可用',
  },
  {
    kind: 'docx',
    label: 'Word 文档',
    extensions: '.docx',
    engine: 'mammoth',
    note: '输出语义 HTML，不保留原排版；老版 .doc 不支持',
  },
  {
    kind: 'xlsx',
    label: 'Excel 工作簿',
    extensions: '.xlsx .xlsm',
    engine: 'ExcelJS',
    note: '逐 sheet 渲染表格，单元格取计算值；老版 .xls 不支持',
  },
  {
    kind: 'csv',
    label: 'CSV / TSV',
    extensions: '.csv .tsv',
    engine: 'PapaParse',
    note: '自动探测分隔符与中文编码（GBK）',
  },
  {
    kind: 'json',
    label: 'JSON',
    extensions: '.json',
    engine: '内置 JSON.parse',
    note: '格式化后输出',
  },
  {
    kind: 'text',
    label: '文本 / 代码',
    extensions: '.txt .log 以及常见代码扩展名',
    engine: '内置',
    note: '自动识别 UTF-8、GBK 与 UTF-16',
  },
  {
    kind: 'html',
    label: 'HTML',
    extensions: '.html .htm .xhtml',
    engine: 'DOMParser + DOMPurify',
    note: '保留内联样式，移除脚本与外部样式表',
  },
  {
    kind: 'svg',
    label: 'SVG 矢量图',
    extensions: '.svg',
    engine: '内置',
    note: '以图片形式内嵌',
  },
  {
    kind: 'image',
    label: '图片',
    extensions: '.png .jpg .jpeg .gif .webp .bmp .avif .ico',
    engine: '内置（Data URL）',
    note: '原图内嵌；长图由浏览器自动分页，首页为文档信息页',
  },
  {
    kind: 'pdf',
    label: 'PDF',
    extensions: '.pdf',
    engine: 'pdf.js',
    note: '仅提取文本层，图片与版面不保留（有损）',
  },
];

/** More than this many columns prints in landscape. */
const LANDSCAPE_COLUMN_THRESHOLD = 8;

const EXTENSION_KINDS: Record<string, FileKind> = {
  md: 'markdown',
  markdown: 'markdown',
  mdx: 'markdown',
  docx: 'docx',
  xlsx: 'xlsx',
  xlsm: 'xlsx',
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  svg: 'svg',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  bmp: 'image',
  avif: 'image',
  ico: 'image',
  pdf: 'pdf',
};

/** Formats people reach for but no browser-side library parses well. */
const UNSUPPORTED_HINTS: Record<string, string> = {
  doc: '老版 Word 的 .doc 无法在浏览器中解析，请先「另存为 .docx」。',
  wps: 'WPS 文字格式暂不支持，请先「另存为 .docx」。',
  odt: 'OpenDocument 文档暂不支持，请先「另存为 .docx」。',
  xls: '老版 Excel 的 .xls 无法在浏览器中解析，请先「另存为 .xlsx」。',
  et: 'WPS 表格格式暂不支持，请先「另存为 .xlsx」。',
  ods: 'OpenDocument 表格暂不支持，请先「另存为 .xlsx」。',
  ppt: 'PowerPoint 文件暂不支持，可先导出为 PDF。',
  pptx: 'PowerPoint 文件暂不支持，可先导出为 PDF。',
  dps: 'WPS 演示格式暂不支持，可先导出为 PDF。',
};

const TEXT_EXTENSIONS = new Set([
  'txt',
  'log',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'py',
  'java',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'go',
  'rs',
  'rb',
  'php',
  'sql',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'yml',
  'yaml',
  'toml',
  'ini',
  'conf',
  'cfg',
  'xml',
  'css',
  'scss',
  'less',
  'vue',
  'svelte',
  'kt',
  'swift',
  'scala',
  'dart',
  'r',
  'lua',
  'pl',
  'properties',
  'gitignore',
  'dockerignore',
  'editorconfig',
  'env',
  'diff',
  'patch',
]);

export function detectFileKind(fileName: string, mimeType = ''): FileKind {
  const extension = fileName.toLowerCase().split('.').pop() ?? '';
  const byExtension = EXTENSION_KINDS[extension];
  if (byExtension) return byExtension;
  if (TEXT_EXTENSIONS.has(extension)) return 'text';
  const mime = mimeType.toLowerCase();
  if (mime === 'image/svg+xml') return 'svg';
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'application/json' || mime.endsWith('+json')) return 'json';
  if (mime.startsWith('text/')) return 'text';
  const supported = SUPPORTED_TYPES.map((type) => type.extensions).join('、');
  const hint = UNSUPPORTED_HINTS[extension];
  throw new Error(
    `不支持的文件类型「.${extension || fileName}」。${hint ? `${hint}` : ''}当前支持：${supported}。`,
  );
}

/** True when the table is too wide to stay readable on a portrait page. */
export function prefersLandscape(columns: number | undefined): boolean {
  return (columns ?? 0) > LANDSCAPE_COLUMN_THRESHOLD;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Decodes user files leniently. Excel on Chinese Windows exports GBK text
 * files and Notepad saves UTF-16, neither of which `Blob.text()` handles.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('gbk').decode(bytes);
  }
}

async function readText(file: File): Promise<string> {
  return decodeText(new Uint8Array(await file.arrayBuffer()));
}

type Sanitize = (html: string, options?: { WHOLE_DOCUMENT?: boolean }) => string;

let domPurifyLoader: Promise<Sanitize> | undefined;

/** Loads DOMPurify lazily and returns a bound `sanitize` function. */
function loadSanitizer(): Promise<Sanitize> {
  domPurifyLoader ??= (async () => {
    const mod = await import('dompurify');
    type Purifier = { sanitize?: Sanitize; isSupported?: boolean };
    const defaultExport = mod.default as unknown as Purifier | ((window: unknown) => Purifier);
    const purifier =
      typeof defaultExport === 'function'
        ? defaultExport(globalThis.window)
        : (defaultExport ?? {});
    if (typeof purifier.sanitize !== 'function' || purifier.isSupported === false) {
      throw new Error('无法加载 HTML 净化组件。');
    }
    return purifier.sanitize;
  })();
  return domPurifyLoader;
}

async function sanitizeHtml(html: string, options?: { WHOLE_DOCUMENT?: boolean }): Promise<string> {
  const sanitize = await loadSanitizer();
  return sanitize(html, options);
}

/**
 * Reads one export from a dynamically imported CommonJS dependency. Module
 * shape depends on the toolchain: Vite's dev server and Node expose detected
 * named exports, while the esbuild production bundle of a `module.exports =
 * object` package only exposes `default`. Looking at both keeps every
 * environment on the same code path.
 */
export function readExport<T>(mod: unknown, name: string): T | undefined {
  const direct = (mod as Partial<Record<string, unknown>> | null | undefined)?.[name];
  if (direct !== undefined) return direct as T;
  const wrapped = (mod as { default?: unknown } | null | undefined)?.default;
  const nested = (wrapped as Partial<Record<string, unknown>> | null | undefined)?.[name];
  return nested !== undefined ? (nested as T) : undefined;
}

type MammothConvert = (input: {
  /** Browser build entry point. */
  arrayBuffer: ArrayBuffer;
  /** Node build entry point (used by the test runner). */
  buffer?: ArrayBuffer;
}) => Promise<{ value: string; messages: { type: string; message: string }[] }>;

async function loadMammoth(): Promise<MammothConvert> {
  const convert = readExport<MammothConvert>(await import('mammoth'), 'convertToHtml');
  if (typeof convert === 'function') return convert;
  throw new Error('无法加载 Word 转换引擎。');
}

type WorkbookInstance = {
  worksheets: Worksheet[];
  xlsx: { load(data: ArrayBuffer): Promise<unknown> };
};
type WorkbookConstructor = new () => WorkbookInstance;

async function loadWorkbookConstructor(): Promise<WorkbookConstructor> {
  const Workbook = readExport<WorkbookConstructor>(await import('exceljs'), 'Workbook');
  if (typeof Workbook === 'function') return Workbook;
  throw new Error('无法加载 Excel 解析引擎。');
}

type PapaParse = (typeof import('papaparse'))['parse'];

async function loadPapaParse(): Promise<PapaParse> {
  const parse = readExport<PapaParse>(await import('papaparse'), 'parse');
  if (typeof parse === 'function') return parse;
  throw new Error('无法加载 CSV 解析引擎。');
}

function cellText(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().replace('T', ' ').slice(0, 19);
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
    if ('result' in value) return cellText(value.result as CellValue);
    if ('text' in value && typeof value.text === 'string') return value.text;
    if ('error' in value && value.error) return `#${String(value.error)}`;
    return '';
  }
  return String(value);
}

function renderRowsAsTable(rows: string[][]): Converted {
  if (!rows.length) return { html: '<p class="empty">（无数据）</p>', columns: 0 };
  const cells = (row: string[], tag: 'th' | 'td') =>
    row.map((cell) => `<${tag}>${escapeHtml(cell)}</${tag}>`).join('');
  const [first, ...rest] = rows;
  const bodyRows = rest.map((row) => `<tr>${cells(row, 'td')}</tr>`);
  return {
    html: `<table><thead><tr>${cells(first, 'th')}</tr></thead><tbody>${bodyRows.join('')}</tbody></table>`,
    columns: Math.max(...rows.map((row) => row.length)),
  };
}

function renderWorksheet(worksheet: Worksheet): string[] {
  const rows: string[][] = [];
  worksheet.eachRow({ includeEmpty: true }, (row) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell) => {
      cells.push(cellText(cell.value));
    });
    rows.push(cells);
  });
  return [`<h2>${escapeHtml(worksheet.name)}</h2>`, renderRowsAsTable(rows).html];
}

async function convertMarkdown(file: File): Promise<Converted> {
  const source = await readText(file);
  const { marked } = await import('marked');
  const raw = await marked.parse(source, { gfm: true, breaks: true });
  return { html: await sanitizeHtml(raw) };
}

async function convertDocx(file: File): Promise<Converted> {
  const arrayBuffer = await file.arrayBuffer();
  const convertToHtml = await loadMammoth();
  const { value, messages } = await convertToHtml({ arrayBuffer, buffer: arrayBuffer });
  const warnings = messages
    .filter((message) => message.type === 'warning')
    .map((message) => `Word 转换警告：${message.message}`);
  warnings.push('Word 文档按语义结构转换，不保留原始字体与排版。');
  return { html: await sanitizeHtml(value), warnings };
}

async function convertSpreadsheet(file: File): Promise<Converted> {
  const arrayBuffer = await file.arrayBuffer();
  const Workbook = await loadWorkbookConstructor();
  const workbook = new Workbook();
  await workbook.xlsx.load(arrayBuffer);
  const worksheets = workbook.worksheets.filter(
    (worksheet) => worksheet.rowCount > 0 || worksheet.columnCount > 0,
  );
  if (!worksheets.length) {
    return { html: '<p class="empty">（工作簿中没有内容）</p>', warnings: [] };
  }
  return {
    html: worksheets.map(renderWorksheet).join('\n'),
    columns: Math.max(...worksheets.map((worksheet) => worksheet.columnCount)),
    warnings: [
      '公式单元格输出文件中保存的计算结果，不显示公式本身；百分比、货币等数字显示格式不保留。',
    ],
  };
}

async function convertCsv(file: File, kind: 'csv' | 'tsv'): Promise<Converted> {
  const source = await readText(file);
  const parse = await loadPapaParse();
  const parsed = parse<string[]>(source, {
    delimiter: kind === 'tsv' ? '\t' : '',
    header: false,
    skipEmptyLines: 'greedy',
  });
  const rows = parsed.data.map((row) => row.map((cell) => String(cell ?? '')));
  const warnings = parsed.errors
    .slice(0, 3)
    .map((error) => `第 ${error.row ? error.row + 1 : '?'} 行解析警告：${error.message}`);
  return { ...renderRowsAsTable(rows), warnings };
}

async function convertJson(file: File): Promise<Converted> {
  const source = await readText(file);
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`JSON 解析失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
  return { html: `<pre class="code">${escapeHtml(JSON.stringify(parsed, null, 2))}</pre>` };
}

async function convertText(file: File): Promise<Converted> {
  const source = await readText(file);
  return { html: `<pre class="code">${escapeHtml(source)}</pre>` };
}

/**
 * Keeps the look of HTML sources by carrying their inline styles over, while
 * scripts, event handlers, frames and external style sheets are dropped.
 */
async function convertHtmlDocument(file: File): Promise<Converted> {
  const source = await readText(file);
  const clean = await sanitizeHtml(source, { WHOLE_DOCUMENT: true });
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  const headHtml = [...doc.head.querySelectorAll('style')]
    .map((style) => style.outerHTML)
    .join('\n');
  return {
    html: doc.body.innerHTML,
    headHtml: headHtml || undefined,
    warnings: ['HTML 中的脚本、事件处理器与外部样式表已出于安全考虑被移除，内联样式会保留。'],
  };
}

async function convertSvg(file: File): Promise<Converted> {
  const source = await readText(file);
  const dataUri = `data:image/svg+xml;utf8,${encodeURIComponent(source)}`;
  return {
    html: `<figure class="media"><img src="${dataUri}" alt="" /><figcaption>${escapeHtml(file.name)} · ${formatBytes(file.size)}</figcaption></figure>`,
  };
}

async function convertImage(file: File, title: string): Promise<Converted> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)), { once: true });
    reader.addEventListener('error', () => reject(new Error('图片读取失败。')), { once: true });
    reader.readAsDataURL(file);
  });
  // The document's print CSS makes images block-level, so Chrome's print
  // engine splits a tall screenshot across pages on its own; a controlled
  // experiment over markup and CSS variants showed manual canvas slicing
  // buys nothing beyond that, so the pipeline stays out of the image business.
  return {
    html: `<figure class="media"><img src="${dataUrl}" alt="${escapeHtml(
      title,
    )}" /><figcaption>${escapeHtml(file.name)} · ${formatBytes(file.size)}</figcaption></figure>`,
  };
}

let pdfWorkerPort: Worker | undefined;

function ensurePdfWorker(): Worker | undefined {
  if (pdfWorkerPort) return pdfWorkerPort;
  if (typeof Worker === 'undefined') return undefined;
  pdfWorkerPort = new Worker(new URL('./pdf-worker', import.meta.url), { type: 'module' });
  return pdfWorkerPort;
}

/** Resolves the optional pdf.js data assets that ship as static files. */
function pdfAssetUrl(path: string): string {
  return new URL(`pdfjs/${path}`, document.baseURI).href;
}

/**
 * Joins pdf.js text items into lines. Items on the same line are glued unless
 * the horizontal gap between them is wide enough to be a word space, which
 * keeps Latin words apart without inserting spaces between CJK glyphs.
 */
export function joinTextItems(items: readonly (TextItem | TextMarkedContent)[]): string {
  let text = '';
  let last: TextItem | undefined;
  for (const item of items) {
    if (!('str' in item)) continue;
    const fontSize = Math.hypot(item.transform[2], item.transform[3]) || 1;
    const gap = last ? item.transform[4] - (last.transform[4] + last.width) : 0;
    if (last && !/\s$/.test(text) && !/^\s/.test(item.str) && gap > fontSize * 0.12) {
      text += ' ';
    }
    text += item.str;
    if (item.hasEOL) text += '\n';
    last = item;
  }
  return text;
}

async function convertPdf(file: File): Promise<Converted> {
  const data = new Uint8Array(await file.arrayBuffer());
  const pdfjs = await import('pdfjs-dist');
  const workerPort = ensurePdfWorker();
  if (workerPort) pdfjs.GlobalWorkerOptions.workerPort = workerPort;
  const loadingTask = pdfjs.getDocument({
    data,
    // Chinese PDFs rely on predefined CMaps to decode their text layer.
    cMapUrl: pdfAssetUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: pdfAssetUrl('standard_fonts/'),
  });
  const doc = await loadingTask.promise;
  const pages: string[] = [];
  try {
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const textContent = await page.getTextContent();
      pages.push(
        `<section class="pdf-page"><h2>第 ${pageNumber} 页</h2><pre class="code">${escapeHtml(joinTextItems(textContent.items))}</pre></section>`,
      );
    }
  } finally {
    await loadingTask.destroy();
  }
  return {
    html: pages.join('\n') || '<p class="empty">（此 PDF 没有页面）</p>',
    warnings: ['PDF 仅提取文本层，图片与版面不保留，复杂排版会有损。'],
  };
}

/** Converts a user-selected file into a sanitized HTML fragment. */
export async function convertFile(file: File): Promise<ConversionResult> {
  const kind = detectFileKind(file.name, file.type);
  const title = file.name.replace(/\.[^.]+$/, '') || file.name;
  const converted = await (async (): Promise<Converted> => {
    switch (kind) {
      case 'markdown':
        return convertMarkdown(file);
      case 'docx':
        return convertDocx(file);
      case 'xlsx':
        return convertSpreadsheet(file);
      case 'csv':
      case 'tsv':
        return convertCsv(file, kind);
      case 'json':
        return convertJson(file);
      case 'text':
        return convertText(file);
      case 'html':
        return convertHtmlDocument(file);
      case 'svg':
        return convertSvg(file);
      case 'image':
        return convertImage(file, title);
      case 'pdf':
        return convertPdf(file);
    }
  })();
  const { html, warnings = [], headHtml, columns } = converted;
  return {
    kind,
    title,
    fileName: file.name,
    byteSize: file.size,
    bodyHtml: html,
    headHtml,
    columns,
    warnings,
  };
}
