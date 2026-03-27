import {
  query,
  type SDKMessage,
  type SDKAssistantMessage,
  type SDKUserMessage,
  type SDKResultMessage,
  type SDKResultError,
  type SDKPartialAssistantMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { execSync } from 'child_process';
import * as vscode from 'vscode';
import { ToolEmitter } from './types';

/** Resolve the absolute path to the `claude` CLI, searching common install locations. */
function findClaudePath(): string | undefined {
  // 1. Try PATH as-is (works if VS Code inherited the right shell PATH)
  try {
    const p = execSync('which claude', { encoding: 'utf8' }).trim();
    if (p) return p;
  } catch { /* not on PATH */ }

  // 2. Common install locations
  const candidates = [
    '/usr/local/bin/claude',
    `${process.env.HOME}/.local/bin/claude`,
    `${process.env.HOME}/.npm-global/bin/claude`,
    '/opt/homebrew/bin/claude',
    '/usr/bin/claude',
  ];
  for (const c of candidates) {
    try {
      execSync(`test -x ${c}`, { encoding: 'utf8' });
      return c;
    } catch { /* not found */ }
  }
  return undefined;
}

export class AgentRunner {
  private apiKey: string;
  private sessionId: string | null = null;
  private currentQuery: ReturnType<typeof query> | null = null;
  private claudePath: string | undefined;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
    this.claudePath = findClaudePath();
  }

  setApiKey(apiKey: string): void {
    this.apiKey = apiKey;
  }

  clearHistory(): void {
    this.sessionId = null;
  }

  stop(): void {
    this.currentQuery?.interrupt();
  }

  async run(userMessage: string, emit: ToolEmitter, model: string, mode: 'normal' | 'plan' | 'think' = 'normal'): Promise<void> {
    if (!this.apiKey) {
      emit({ type: 'error', error: 'No API key configured. Please enter your Anthropic API key.' });
      return;
    }

    if (!this.claudePath) {
      emit({
        type: 'error',
        error: 'Claude CLI not found. Install it with: npm install -g @anthropic-ai/claude-code',
      });
      return;
    }

    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();

    const q = query({
      prompt: userMessage,
      options: {
        cwd,
        model,
        pathToClaudeCodeExecutable: this.claudePath,
        env: { ...process.env, ANTHROPIC_API_KEY: this.apiKey } as Record<string, string>,
        allowedTools: [
          'Read', 'Write', 'Edit', 'Bash', 'Glob', 'Grep',
          'WebSearch', 'WebFetch', 'AskUserQuestion', 'Agent',
          'MultiEdit', 'NotebookRead', 'NotebookEdit', 'TodoRead', 'TodoWrite',
        ],
        canUseTool: async () => ({ behavior: 'allow' as const }),
        permissionMode: mode === 'plan' ? 'plan' : 'acceptEdits',
        includePartialMessages: true,
        ...(mode === 'think' ? {
          thinking: { type: 'adaptive' as const },
          thinkingEffortLevel: 'high' as const,
        } : {}),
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
          if (msg.error === 'authentication_failed') {
            emit({ type: 'auth_error' });
            break;
          }
          const errMap: Record<string, string> = {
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
          const err = msg as SDKResultError;
          const detail = err.errors?.join('; ') ?? err.subtype;
          emit({ type: 'error', error: `Agent stopped: ${detail}` });
        }
        break;
      }

      // ── System init — save session_id for multi-turn resume ──────────────
      case 'system': {
        const sys = message as { type: 'system'; subtype: string; session_id: string };
        if (sys.subtype === 'init') {
          this.sessionId = sys.session_id;
        }
        break;
      }

      default:
        break;
    }
  }
}
