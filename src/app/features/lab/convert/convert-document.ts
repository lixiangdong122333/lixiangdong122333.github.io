/**
 * Wraps a conversion result into a standalone, print-friendly HTML document.
 * The same document is used for the HTML download of "Anything to HTML" and
 * for the native print frame of "Anything to PDF", so what you preview is
 * exactly what you download or print.
 */

import type { ConversionResult } from './convert-pipeline';
import { escapeHtml, formatBytes, prefersLandscape, SUPPORTED_TYPES } from './convert-pipeline';

const DOCUMENT_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; }
body {
  margin: 0;
  padding: 24px;
  background: #ffffff;
  color: #111827;
  font: 15px/1.7 "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei",
    "Noto Sans CJK SC", "Source Han Sans SC", sans-serif;
}
main { max-width: 960px; margin: 0 auto; }
.doc-header { border-bottom: 2px solid #d1d5db; padding-bottom: 16px; margin-bottom: 24px; }
.doc-header h1 { font-size: 24px; line-height: 1.3; margin: 0; }
.doc-meta { color: #6b7280; font-size: 12px; margin: 8px 0 0; }
.warnings {
  margin: 0 0 24px;
  padding: 12px 16px;
  border-left: 4px solid #d97706;
  background: #fffbeb;
  color: #92400e;
  font-size: 13px;
}
.warnings ul { margin: 0; padding-left: 20px; }
h2 { font-size: 18px; margin: 24px 0 8px; }
table { border-collapse: collapse; width: 100%; margin: 16px 0; font-size: 13px; }
th, td {
  border: 2px solid #d1d5db;
  padding: 8px 12px;
  text-align: left;
  vertical-align: top;
  word-break: break-word;
}
th { background: #f3f4f6; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; }
pre.code {
  white-space: pre-wrap;
  word-break: break-word;
  font: 13px/1.6 ui-monospace, Consolas, "Courier New", monospace;
  background: #f4f4f5;
  border: 2px solid #e4e4e7;
  padding: 12px 16px;
  margin: 16px 0;
}
figure.media { margin: 16px 0; }
/* Block-level images fragment across pages in Chrome's print engine, so a
   tall screenshot fills page 1 onwards instead of being pushed to page 2. */
figure.media img { display: block; max-width: 100%; height: auto; }
figure.media figcaption { color: #6b7280; font-size: 12px; margin-top: 8px; }
figure.media figcaption { color: #6b7280; font-size: 12px; margin-top: 8px; }
.pdf-page { page-break-after: always; }
.pdf-page:last-child { page-break-after: auto; }
.pdf-page h2 { margin: 20px 0 8px; font-size: 15px; color: #6b7280; }
p.empty { color: #6b7280; font-style: italic; }
@media print {
  body { padding: 0; }
}
`;

const PORTRAIT_PAGE = '@page { size: A4 portrait; margin: 16mm; }';
const LANDSCAPE_PAGE = '@page { size: A4 landscape; margin: 16mm; }';

function kindLabel(kind: ConversionResult['kind']): string {
  return SUPPORTED_TYPES.find((type) => type.kind === kind)?.label ?? kind;
}

function formatTimestamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** Builds the complete standalone HTML document for download and printing. */
export function buildDocument(result: ConversionResult): string {
  const warnings = result.warnings.length
    ? `<div class="warnings"><ul>${result.warnings
        .map((warning) => `<li>${escapeHtml(warning)}</li>`)
        .join('')}</ul></div>`
    : '';
  // Base styles first, then the source document's own styles so the latter win.
  const styles = `<style>${DOCUMENT_CSS}${
    prefersLandscape(result.columns) ? LANDSCAPE_PAGE : PORTRAIT_PAGE
  }</style>${result.headHtml ? `\n${result.headHtml}` : ''}`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Xiangdong Lab file converter">
<title>${escapeHtml(result.title)}</title>
${styles}
</head>
<body>
<header class="doc-header">
<h1>${escapeHtml(result.title)}</h1>
<p class="doc-meta">${escapeHtml(result.fileName)} · ${escapeHtml(
    kindLabel(result.kind),
  )} · ${formatBytes(result.byteSize)} · 转换于 ${formatTimestamp(new Date())} · 本地转换，未上传任何数据</p>
</header>
${warnings}
<main>${result.bodyHtml}</main>
</body>
</html>`;
}
