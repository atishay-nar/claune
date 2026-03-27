export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'tool_start'; toolId: string; toolName: string; toolInput?: Record<string, unknown> }
  | { type: 'tool_end';   toolId: string; toolOutput: string }
  | { type: 'tool_error'; toolId: string; error: string }
  | { type: 'done' }
  | { type: 'error'; error: string }
  | { type: 'auth_error' };

export type ToolEmitter = (event: StreamEvent) => void;
