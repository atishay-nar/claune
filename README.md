# Claude Code — VS Code Extension

A VS Code extension that replicates the Claude Code experience, powered by the Anthropic API. Ask Claude to read, write, edit files, run shell commands, and search your codebase — all from a native sidebar panel.

## Features

- **Persistent sidebar chat panel** — ask Claude anything about your code
- **Full agentic loop** — Claude autonomously uses tools to complete multi-step tasks
- **Streaming responses** — see Claude's thinking and tool use in real-time
- **6 built-in tools**: `Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep`
- **Collapsible tool blocks** — click any tool call to see input/output
- **@-mention files** — type `@filename` in the input to autocomplete and include file context
- **Stop button** — cancel any in-progress agent run
- **New Chat** — clear conversation history and start fresh
- **Model selection** — choose between Opus, Sonnet, or Haiku
- **Welcome suggestions** — quick-start prompts for common tasks

## Setup

1. Open VS Code and load the extension (see Development below)
2. Click the **◆ Claude Code** icon in the Activity Bar (left sidebar)
3. Click **⚙** to open settings and paste your Anthropic API key
4. Start chatting!

Alternatively, set your API key via the Command Palette (`Ctrl+Shift+P` → `Claude Code: Set API Key`).

## Usage

| Action | How |
|--------|-----|
| Send message | Type and press `Enter` |
| New line | `Shift+Enter` |
| Mention a file | Type `@` and start typing a filename |
| Stop agent | Click **■** in the header |
| New chat | Click **＋** in the header |
| Settings | Click **⚙** in the header |

### Example prompts

- "What files are in this workspace?"
- "Read package.json and explain the dependencies"
- "Find all TODO comments and summarize them"
- "Add error handling to src/api.ts"
- "Run the tests and fix any failures"
- "Refactor the auth module to use async/await"

## Development

```bash
git clone https://github.com/your-username/claude-code-vscode
cd claude-code-vscode
npm install
npm run compile
```

Then in VS Code: press `F5` to launch the Extension Development Host.

## Architecture

```
src/
├── extension.ts       Entry point — registers the webview panel and commands
├── ChatPanel.ts       WebviewViewProvider — bridges extension ↔ webview IPC
├── AgentRunner.ts     Agentic loop using @anthropic-ai/sdk streaming API
├── types.ts           Shared TypeScript types
└── tools/
    ├── ReadTool.ts    Read files via VS Code workspace API
    ├── WriteTool.ts   Create/overwrite files via WorkspaceEdit
    ├── EditTool.ts    Targeted string replacement via WorkspaceEdit
    ├── BashTool.ts    Shell command execution (workspace CWD)
    ├── GlobTool.ts    File pattern search via workspace.findFiles()
    └── GrepTool.ts    Content search via ripgrep/grep

webview/
├── index.html         Chat UI shell (CSP-compliant)
├── style.css          VS Code CSS variable theming
└── chat.js            Streaming event state machine + @-mention
```

## Supported Models

- `claude-opus-4-6` — Most capable (default)
- `claude-sonnet-4-6` — Balanced speed/quality
- `claude-haiku-4-5-20251001` — Fastest

## Requirements

- VS Code 1.85+
- Anthropic API key ([get one here](https://console.anthropic.com/))
- Node.js 18+ (for the extension host)
