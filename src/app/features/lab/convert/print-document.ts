/**
 * Renders an HTML document in a hidden iframe and opens the browser's native
 * print dialog on it. This is the PDF engine of the "Anything to PDF" tool:
 * the browser itself performs the HTML-to-PDF conversion, which keeps text
 * vectorized and makes system fonts (including CJK) work without embedding.
 */

const CLEANUP_TIMEOUT_MS = 60_000;

export async function printHtmlDocument(html: string): Promise<void> {
  if (typeof document === 'undefined') {
    throw new Error('打印只在浏览器中可用。');
  }
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.title = 'print-frame';
  frame.style.cssText =
    'position:fixed;top:0;left:0;width:100%;height:100%;border:0;opacity:0;pointer-events:none;z-index:-1';
  document.body.appendChild(frame);
  try {
    await new Promise<void>((resolve, reject) => {
      frame.addEventListener('load', () => resolve(), { once: true });
      frame.addEventListener('error', () => reject(new Error('打印文档加载失败。')), {
        once: true,
      });
      frame.srcdoc = html;
    });
    const viewport = frame.contentWindow;
    if (!viewport) throw new Error('无法打开打印视图。');
    // Give the frame a moment to lay out before handing it to the print engine.
    await new Promise((resolve) => setTimeout(resolve, 100));
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      frame.remove();
    };
    viewport.addEventListener('afterprint', cleanup, { once: true });
    setTimeout(cleanup, CLEANUP_TIMEOUT_MS);
    viewport.focus();
    viewport.print();
  } catch (error) {
    frame.remove();
    throw error;
  }
}
