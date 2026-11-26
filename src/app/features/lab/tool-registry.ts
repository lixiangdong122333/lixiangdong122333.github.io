import type { AnyLabTool } from './tool-model';
import { FILE_TOOL_DEFINITIONS, TOOL_DEFINITIONS } from './tool-catalog';
import * as processors from './tool-processors';

export { TOOL_CATEGORIES } from './tool-catalog';
export const LAB_TOOLS: AnyLabTool[] = [
  ...TOOL_DEFINITIONS.map(({ processor, ...definition }) => ({
    ...definition,
    kind: 'text' as const,
    process: processors[processor],
  })),
  ...FILE_TOOL_DEFINITIONS,
];
