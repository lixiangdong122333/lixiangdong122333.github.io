/**
 * pdf.js worker entry. Bundled as a dedicated module worker via the
 * `new Worker(new URL('./pdf-worker', import.meta.url), { type: 'module' })`
 * pattern in convert-pipeline.ts, so the worker code stays in its own chunk
 * and is only fetched when a PDF is actually converted.
 */
import 'pdfjs-dist/build/pdf.worker.min.mjs';
