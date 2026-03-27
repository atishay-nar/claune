import type Anthropic from '@anthropic-ai/sdk';

export type { Anthropic };

export interface StreamEvent {
  type: 'text_delta' | 'tool_start' | 'tool_end' | 'tool_error' | 'done' | 'error' | 'auth_error';
  messageId?: string;
  text?: string;
  toolName?: string;
  toolId?: string;
  toolInput?: Record<string, unknown>;
  toolOutput?: string;
  error?: string;
}

export type ToolEmitter = (event: StreamEvent) => void;
