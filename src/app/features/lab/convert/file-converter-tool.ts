import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { ButtonModule } from 'primeng/button';
import { TooltipModule } from 'primeng/tooltip';
import { Icon } from '../../../shared/icon/icon';
import type { LabFileTool } from '../tool-model';
import { buildDocument } from './convert-document';
import {
  convertFile,
  formatBytes,
  SUPPORTED_TYPES,
  type ConversionResult,
} from './convert-pipeline';
import { printHtmlDocument } from './print-document';

@Component({
  selector: 'app-file-converter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ButtonModule, TooltipModule, Icon],
  template: `
    <div
      class="mt-8 border-y-2 border-slate-200 py-8 dark:border-zinc-800"
      [attr.aria-busy]="processing()"
    >
      @if (result(); as conversion) {
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div class="min-w-0">
            <p class="truncate text-base font-semibold">{{ conversion.fileName }}</p>
            <p class="mt-1 text-sm text-slate-600 dark:text-zinc-400">
              {{ kindLabel(conversion.kind) }} · {{ formatBytes(conversion.byteSize) }} · 转换完成
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            @if (tool().fileMode === 'to-html') {
              <button pButton type="button" (click)="download()" class="min-h-12">
                <app-icon name="download" size="sm" />下载 HTML 文件
              </button>
            } @else {
              <button
                pButton
                type="button"
                (click)="print()"
                [disabled]="printing()"
                class="min-h-12"
              >
                <app-icon name="printer" size="sm" />{{
                  printing() ? '正在准备打印' : '打印 / 另存为 PDF'
                }}
              </button>
            }
            <button
              pButton
              type="button"
              severity="secondary"
              (click)="reset()"
              aria-label="转换其他文件"
              pTooltip="转换其他文件"
              class="min-h-12 border-2!"
            >
              <app-icon name="x" size="sm" />重新选择
            </button>
          </div>
        </div>
        @if (tool().fileMode === 'to-pdf') {
          <p class="mt-4 text-sm leading-6 text-slate-600 dark:text-zinc-400" role="note">
            点击打印后，在系统打印对话框的目标打印机中选择「另存为 PDF / Save as
            PDF」。文字保持矢量、中文直接可用。
          </p>
        }
        <h2 class="mt-8 mb-4 text-xl font-bold">预览</h2>
        <iframe
          title="转换结果预览"
          [srcdoc]="documentHtml()"
          sandbox=""
          class="h-[480px] w-full rounded-lg border-2 border-slate-300 bg-white dark:border-zinc-700"
        ></iframe>
        @if (conversion.warnings.length) {
          <div
            class="mt-4 rounded-lg border-2 border-amber-300 bg-amber-50 p-4 text-sm leading-6 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
            role="note"
          >
            <ul class="list-disc pl-5">
              @for (warning of conversion.warnings; track warning) {
                <li>{{ warning }}</li>
              }
            </ul>
          </div>
        }
      } @else {
        <button
          #dropzone
          type="button"
          (click)="pick()"
          (dragenter)="onDragEnter($event)"
          (dragover)="onDragOver($event)"
          (dragleave)="onDragLeave($event, dropzone)"
          (drop)="onDrop($event)"
          class="flex min-h-40 w-full flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed p-8 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
          [class]="
            dragging()
              ? 'border-emerald-600 bg-emerald-50 dark:border-emerald-500 dark:bg-emerald-950'
              : 'border-slate-300 bg-white hover:border-emerald-600 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-emerald-500'
          "
        >
          <app-icon name="file-text" class="text-emerald-700 dark:text-emerald-300" />
          <span class="text-base font-semibold">点击选择文件，或将文件拖到这里</span>
          <span class="text-sm text-slate-600 dark:text-zinc-400">
            {{ processing() ? '正在转换…' : '文件不会离开你的浏览器' }}
          </span>
        </button>
        <input
          #fileInput
          type="file"
          class="sr-only"
          [attr.accept]="acceptList()"
          aria-label="选择要转换的文件"
          (change)="onChange($event)"
        />
      }
      @if (error()) {
        <p role="alert" class="mt-4 text-sm text-rose-700 dark:text-rose-300">{{ error() }}</p>
      }
      <span class="sr-only" role="status">{{ processing() ? '正在转换' : '' }}</span>

      <div class="mt-8">
        <h2 class="mb-4 text-xl font-bold">支持的文件类型</h2>
        <div class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead>
              <tr class="border-b-2 border-slate-200 dark:border-zinc-800">
                <th scope="col" class="py-2 pr-4 font-semibold">类型</th>
                <th scope="col" class="py-2 pr-4 font-semibold">扩展名</th>
                <th scope="col" class="py-2 pr-4 font-semibold">引擎</th>
                <th scope="col" class="py-2 font-semibold">说明</th>
              </tr>
            </thead>
            <tbody>
              @for (type of supportedTypes; track type.kind) {
                <tr class="border-b-2 border-slate-100 dark:border-zinc-800">
                  <td class="py-2 pr-4">{{ type.label }}</td>
                  <td class="py-2 pr-4 font-mono text-xs">{{ type.extensions }}</td>
                  <td class="py-2 pr-4">{{ type.engine }}</td>
                  <td class="py-2 text-slate-600 dark:text-zinc-400">{{ type.note }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `,
})
export class FileConverter {
  readonly tool = input.required<LabFileTool>();
  readonly supportedTypes = SUPPORTED_TYPES;
  readonly processing = signal(false);
  readonly printing = signal(false);
  readonly dragging = signal(false);
  readonly error = signal('');
  readonly result = signal<ConversionResult | undefined>(undefined);
  /** Complete standalone document as a raw string, shared by download and print. */
  readonly documentText = computed(() => {
    const result = this.result();
    return result ? buildDocument(result) : '';
  });
  /**
   * The document is already sanitized by the pipeline (DOMPurify) and the
   * preview frame is sandboxed, so it is explicitly trusted here; otherwise
   * Angular's built-in sanitizer would strip the document's stylesheet.
   */
  readonly documentHtml = computed(() => {
    const text = this.documentText();
    return text ? this.sanitizer.bypassSecurityTrustHtml(text) : '';
  });
  readonly acceptList = computed(() =>
    this.supportedTypes
      .flatMap((type) => type.extensions.split(' '))
      .filter((extension) => extension.startsWith('.'))
      .join(','),
  );
  private readonly sanitizer = inject(DomSanitizer);
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('fileInput');
  private revision = 0;

  formatBytes = formatBytes;

  kindLabel(kind: ConversionResult['kind']): string {
    return this.supportedTypes.find((type) => type.kind === kind)?.label ?? kind;
  }

  pick(): void {
    this.fileInput().nativeElement.click();
  }

  onDragEnter(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(true);
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
  }

  onDragLeave(event: DragEvent, dropzone: HTMLButtonElement): void {
    // Dragging across child elements also fires dragleave; only leaving the
    // dropzone itself should clear the highlight.
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (!dropzone.contains(next)) this.dragging.set(false);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragging.set(false);
    const file = event.dataTransfer?.files?.[0];
    if (file) void this.convert(file);
  }

  onChange(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void this.convert(file);
  }

  async convert(file: File): Promise<void> {
    const revision = ++this.revision;
    this.result.set(undefined);
    this.error.set('');
    this.processing.set(true);
    try {
      const result = await convertFile(file);
      if (revision === this.revision) this.result.set(result);
    } catch (error: unknown) {
      if (revision === this.revision) {
        this.error.set(error instanceof Error ? error.message : '转换失败，请重试或更换文件。');
      }
    } finally {
      if (revision === this.revision) this.processing.set(false);
    }
  }

  async download(): Promise<void> {
    const html = this.documentText();
    const result = this.result();
    if (!html || !result || typeof document === 'undefined') return;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${result.title || 'converted'}.html`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  async print(): Promise<void> {
    const html = this.documentText();
    if (!html) return;
    this.printing.set(true);
    try {
      await printHtmlDocument(html);
    } catch (error: unknown) {
      this.error.set(error instanceof Error ? error.message : '无法打开打印对话框。');
    } finally {
      this.printing.set(false);
    }
  }

  reset(): void {
    this.revision++;
    this.result.set(undefined);
    this.error.set('');
    this.processing.set(false);
    this.printing.set(false);
  }
}
