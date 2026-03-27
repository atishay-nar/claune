import Anthropic from '@anthropic-ai/sdk';
import * as vscode from 'vscode';
import { ToolEmitter, StreamEvent } from './types';
import { readTool } from './tools/ReadTool';
import { writeTool } from './tools/WriteTool';
import { editTool } from './tools/EditTool';
import { bashTool } from './tools/BashTool';
import { globTool } from './tools/GlobTool';
import { grepTool } from './tools/GrepTool';

const TOOL_DEFINITIONS: Anthropic.Tool[] = [
  {
    name: 'Read',
    description: 'Read the contents of a file. Returns line-numbered content.',
    input_schema: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Absolute or relative path to the file to read'
        }
      },
      required: ['file_path']
    }
  },
  {
    name: 'Write',
    description: 'Write content to a file, creating it and any parent directories if needed. Overwrites existing content.',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to file to write' },
        content: { type: 'string', description: 'Full file content to write' }
      },
      required: ['file_path', 'content']
    }
  },
  {
    name: 'Edit',
    description: 'Replace an exact string in a file with new content. The old_string must match the file exactly (including whitespace and indentation).',
    input_schema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the file to edit' },
        old_string: { type: 'string', description: 'Exact string to find and replace (must match exactly)' },
        new_string: { type: 'string', description: 'String to replace it with' }
      },
      required: ['file_path', 'old_string', 'new_string']
    }
  },
  {
    name: 'Bash',
    description: 'Execute a shell command in the workspace directory. Returns stdout and stderr combined.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        timeout: { type: 'number', description: 'Timeout in milliseconds (default: 30000, max: 120000)' }
      },
      required: ['command']
    }
  },
  {
    name: 'Glob',
    description: 'Find files matching a glob pattern in the workspace.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern e.g. **/*.ts or src/**/*.tsx' },
        path: { type: 'string', description: 'Optional subdirectory to search within' }
      },
      required: ['pattern']
    }
  },
  {
    name: 'Grep',
    description: 'Search for a regex pattern in files across the workspace.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex pattern to search for' },
        path: { type: 'string', description: 'Directory to search in (relative to workspace)' },
        glob: { type: 'string', description: 'File glob filter e.g. *.ts' }
      },
      required: ['pattern']
    }
  }
];

async function executeTool(
  toolName: string,
  toolInput: Record<string, unknown>
): Promise<string> {
  switch (toolName) {
    case 'Read':
      return readTool(toolInput as { file_path: string });
    case 'Write':
      return writeTool(toolInput as { file_path: string; content: string });
    case 'Edit':
      return editTool(toolInput as { file_path: string; old_string: string; new_string: string });
    case 'Bash':
      return bashTool(toolInput as { command: string; timeout?: number });
    case 'Glob':
      return globTool(toolInput as { pattern: string; path?: string });
    case 'Grep':
      return grepTool(toolInput as { pattern: string; path?: string; glob?: string });
    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

export class AgentRunner {
  private client: Anthropic;
  private abortController: AbortController | null = null;
  private conversationHistory: Anthropic.MessageParam[] = [];

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  setApiKey(apiKey: string): void {
    this.client = new Anthropic({ apiKey });
  }

  clearHistory(): void {
    this.conversationHistory = [];
  }

  getHistoryLength(): number {
    return this.conversationHistory.length;
  }

  stop(): void {
    this.abortController?.abort();
  }

  async run(
    userMessage: string,
    emit: ToolEmitter,
    model: string = 'claude-opus-4-6'
  ): Promise<void> {
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const systemPrompt = [
      'You are Claude Code, an AI coding assistant integrated directly into VS Code.',
      `Current workspace: ${cwd ?? 'No workspace open'}`,
      '',
      'You have access to tools to read files, write files, make targeted edits, run shell commands, and search the codebase.',
      'Guidelines:',
      '- Prefer Edit over Write when making targeted changes to existing files',
      '- Use Glob to discover file structure before diving in',
      '- Use Grep to find usages, definitions, or patterns across the codebase',
      '- Always read a file before editing it',
      '- Think step by step before acting',
      '- Be concise in your explanations — the user can see tool results directly',
    ].join('\n');

    // Add user message to history
    this.conversationHistory.push({ role: 'user', content: userMessage });

    // Agentic loop
    while (true) {
      if (signal.aborted) {
        emit({ type: 'error', error: 'Stopped by user' });
        return;
      }

      try {
        const stream = this.client.messages.stream({
          model,
          max_tokens: 8096,
          system: systemPrompt,
          tools: TOOL_DEFINITIONS,
          messages: this.conversationHistory,
        });

        // Track streaming state per content block
        let currentToolId: string | null = null;
        let currentToolName: string | null = null;
        let currentToolInputJson = '';
        const messageId = `msg_${Date.now()}`;

        for await (const event of stream) {
          if (signal.aborted) break;

          if (event.type === 'content_block_start') {
            const block = event.content_block;
            if (block.type === 'tool_use') {
              currentToolId = block.id;
              currentToolName = block.name;
              currentToolInputJson = '';
              // Emit tool_start immediately so UI shows tool is beginning
              emit({ type: 'tool_start', toolId: block.id, toolName: block.name });
            }
          } else if (event.type === 'content_block_delta') {
            const delta = event.delta;
            if (delta.type === 'text_delta') {
              emit({ type: 'text_delta', messageId, text: delta.text });
            } else if (delta.type === 'input_json_delta') {
              currentToolInputJson += delta.partial_json;
            }
          } else if (event.type === 'content_block_stop') {
            // Finalize tool input once we have the complete JSON
            if (currentToolId && currentToolName && currentToolInputJson) {
              try {
                const parsedInput = JSON.parse(currentToolInputJson);
                // Re-emit with parsed input so UI can show what's being passed
                emit({
                  type: 'tool_start',
                  toolId: currentToolId,
                  toolName: currentToolName,
                  toolInput: parsedInput,
                });
              } catch {
                // JSON parse failed — ignore, tool will likely fail too
              }
            }
            currentToolId = null;
            currentToolName = null;
            currentToolInputJson = '';
          }
        }

        if (signal.aborted) {
          emit({ type: 'error', error: 'Stopped by user' });
          return;
        }

        const finalMessage = await stream.finalMessage();

        // Add assistant response to history
        this.conversationHistory.push({
          role: 'assistant',
          content: finalMessage.content,
        });

        // Done if no tool use
        if (finalMessage.stop_reason === 'end_turn') {
          emit({ type: 'done' });
          return;
        }

        if (finalMessage.stop_reason !== 'tool_use') {
          emit({ type: 'done' });
          return;
        }

        // Execute all tool calls
        const toolUseBlocks = finalMessage.content.filter(
          (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
        );

        if (toolUseBlocks.length === 0) {
          emit({ type: 'done' });
          return;
        }

        const toolResults: Anthropic.ToolResultBlockParam[] = [];

        for (const toolBlock of toolUseBlocks) {
          if (signal.aborted) break;

          try {
            const output = await executeTool(
              toolBlock.name,
              toolBlock.input as Record<string, unknown>
            );

            emit({
              type: 'tool_end',
              toolId: toolBlock.id,
              toolName: toolBlock.name,
              // Truncate long output for display; full output goes to Claude
              toolOutput: output.length > 600
                ? output.substring(0, 600) + '\n… (truncated for display)'
                : output,
            });

            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolBlock.id,
              content: output,
            });
          } catch (e: unknown) {
            const errorMsg = e instanceof Error ? e.message : String(e);

            emit({
              type: 'tool_error',
              toolId: toolBlock.id,
              toolName: toolBlock.name,
              error: errorMsg,
            });

            toolResults.push({
              type: 'tool_result',
              tool_use_id: toolBlock.id,
              content: `Error: ${errorMsg}`,
              is_error: true,
            });
          }
        }

        if (signal.aborted) {
          emit({ type: 'error', error: 'Stopped by user' });
          return;
        }

        // Add tool results to history and loop
        this.conversationHistory.push({
          role: 'user',
          content: toolResults,
        });

      } catch (e: unknown) {
        if (signal.aborted || (e instanceof Error && e.name === 'AbortError')) {
          emit({ type: 'error', error: 'Stopped by user' });
        } else {
          const msg = e instanceof Error ? e.message : String(e);
          emit({ type: 'error', error: msg });
        }
        return;
      }
    }
  }
}
