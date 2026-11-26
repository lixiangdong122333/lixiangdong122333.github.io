import type { IconName } from '../../shared/icon/icon';

export type ToolCategory = 'Data' | 'Text' | 'Encode' | 'Time' | 'Developer' | 'Design' | 'Convert';
export interface ToolField {
  key: string;
  label: string;
  type: 'textarea' | 'text' | 'number' | 'color' | 'select';
  value?: string;
  placeholder?: string;
  options?: { label: string; value: string }[];
}
export interface ToolResult {
  text: string;
  changes?: { value: string; added: boolean; removed: boolean }[];
  preview?: { foreground: string; background: string };
  /** HTML flavor written to the clipboard as text/html, alongside text/plain. */
  richText?: string;
  /** Plain flavor paired with richText; the output text is used when absent. */
  plainText?: string;
}
export type ToolProcessor = (
  values: Readonly<Record<string, string>>,
  action: string,
) => ToolResult | Promise<ToolResult>;
export interface LabToolBase {
  id: string;
  name: string;
  nameZh: string;
  description: string;
  category: ToolCategory;
  icon: IconName;
  keywords: string[];
  featured?: boolean;
  about: string;
  related: string[];
}
export interface LabTool extends LabToolBase {
  kind: 'text';
  fields: ToolField[];
  actions: { id: string; label: string }[];
  process: ToolProcessor;
}

export type FileToolMode = 'to-html' | 'to-pdf';

export interface LabFileTool extends LabToolBase {
  kind: 'file';
  fileMode: FileToolMode;
}

export type AnyLabTool = LabTool | LabFileTool;
