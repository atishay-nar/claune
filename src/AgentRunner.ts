import {
  query,
  type SDKMessage,
  type SDKAssistantMessage,
  type SDKUserMessage,
  type SDKResultMessage,
  type SDKPartialAssistantMessage,
} from '@anthropic-ai/claude-agent-sdk';
import * as vscode from 'vscode';
import { ToolEmitter } from './types';

export class AgentRunner {
  private apiKey: string;
  private sessionId: string | null = null;
  private currentQuery: ReturnType<typeof query> | null = null;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  setApiKey(apiKey: string): void {
    this.apiKey = apiKey;
  }

  clearHistory(): void {
    // Forget session so the next call starts fresh
    this.sessionId = null;
  }

  stop(): void {
    this.currentQuery?.interrupt();
  }

  async run(userMessage: string, emit: ToolEmitter, model: string): Promise<void> {
    // The SDK subprocess reads the API key from the environment
    process.env.ANTHROPIC_API_KEY = this.apiKey;

    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

    const q = query({
      prompt: userMessage,
      options: {
        cwd,
        model,
        // Pre-approve all standard tools so no interactive prompts appear
        allowedTools: [
          'Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep',
          'WebSearch', 'WebFetch', 'AskUserQuestion', 'Agent',
          'MultiEdit', 'NotebookRead', 'NotebookEdit', 'TodoRead', 'TodoWrite',
        ],
        // Additional blanket approval via canUseTool for any tool not in the list above
        canUseTool: async () => ({ behavior: 'allow' as const }),
        permissionMode: 'acceptEdits',
        // Include partial streaming events so text appears incrementally
        includePartialMessages: true,
        // Resume the previous session if one exists (multi-turn conversation)
        ...(this.sessionId ? { resume: this.sessionId } : {}),
      },
    });

    this.currentQuery = q;

    try {
      for await (const message of q) {
        this._handleMessage(message, emit);
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      emit({ type: 'error', error: msg });
    } finally {
      this.currentQuery = null;
    }
  }

  private _handleMessage(message: SDKMessage, emit: ToolEmitter): void {
    switch (message.type) {

      // ── Streaming partial events (text deltas + tool_use start) ──────────
      case 'stream_event': {
        const partial = message as SDKPartialAssistantMessage;
        const event = partial.event;

        if (event.type === 'content_block_start') {
          const block = (event as { content_block: { type: string; id?: string; name?: string } }).content_block;
          if (block.type === 'tool_use' && block.id && block.name) {
            emit({ type: 'tool_start', toolId: block.id, toolName: block.name });
          }
        } else if (event.type === 'content_block_delta') {
          const delta = (event as { delta: { type: string; text?: string } }).delta;
          if (delta.type === 'text_delta' && delta.text) {
            emit({ type: 'text_delta', text: delta.text });
          }
        }
        break;
      }

      // ── Full assistant message — update tool blocks with parsed inputs ────
      case 'assistant': {
        const msg = message as SDKAssistantMessage;

        if (msg.error) {
          const errMap: Record<string, string> = {
            authentication_failed: 'Authentication failed. Check your API key.',
            billing_error: 'Billing error. Check your Anthropic account.',
            rate_limit: 'Rate limit reached. Please wait a moment.',
            invalid_request: 'Invalid request.',
            server_error: 'Anthropic server error. Try again.',
            max_output_tokens: 'Response was cut off (max output tokens).',
          };
          emit({ type: 'error', error: errMap[msg.error] ?? `Error: ${msg.error}` });
          break;
        }

        // Emit updated tool_start with fully-parsed inputs once streaming completes
        for (const block of msg.message.content) {
          if (block.type === 'tool_use') {
            emit({
              type: 'tool_start',
              toolId: block.id,
              toolName: block.name,
              toolInput: block.input as Record<string, unknown>,
            });
          }
        }
        break;
      }

      // ── User message — contains tool results ─────────────────────────────
      case 'user': {
        const msg = message as SDKUserMessage;
        const content = msg.message.content;
        if (!Array.isArray(content)) break;

        for (const block of content) {
          if (block.type !== 'tool_result') continue;

          const isError = block.is_error ?? false;
          const raw = block.content;
          const output =
            typeof raw === 'string'
              ? raw
              : Array.isArray(raw)
              ? raw
                  .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                  .map(b => b.text)
                  .join('\n')
              : '';

          if (isError) {
            emit({
              type: 'tool_error',
              toolId: block.tool_use_id,
              error: output || 'Tool execution failed',
            });
          } else {
            emit({
              type: 'tool_end',
              toolId: block.tool_use_id,
              // Truncate for display; full output was already consumed by Claude
              toolOutput: output.length > 600
                ? output.substring(0, 600) + '\n… (truncated for display)'
                : output,
            });
          }
        }
        break;
      }

      // ── Final result ──────────────────────────────────────────────────────
      case 'result': {
        const msg = message as SDKResultMessage;
        if (msg.subtype === 'success') {
          emit({ type: 'done' });
        } else {
          // SDKResultError
          const errorMsg = (msg as unknown as { error?: string }).error ?? 'Agent stopped with an error.';
          emit({ type: 'error', error: errorMsg });
        }
        break;
      }

      // ── System messages (init, status, etc.) ─────────────────────────────
      case 'system': {
        const sys = message as { type: 'system'; subtype: string; session_id: string };
        if (sys.subtype === 'init') {
          // Save session_id so future calls can resume this conversation
          this.sessionId = sys.session_id;
        }
        break;
      }

      // All other message types (rate_limit_event, tool_progress, etc.) ignored
      default:
        break;
    }
  }
}
