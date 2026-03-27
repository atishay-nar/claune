# Claune Code — VS Code Extension

A VS Code sidebar extension that replicates the Claude Code experience, powered by the [Anthropic Agent SDK](https://github.com/anthropics/anthropic-sdk-python). Claune drives the Claude Code CLI as a subprocess, giving you the full agentic loop — reading, writing, and editing files, running shell commands, and searching your codebase — directly from the VS Code sidebar.

## Features

- **Sidebar chat panel** — opens in the VS Code activity bar, always accessible
- **Multi-conversation tabs** — run several independent agent conversations in parallel; each tab has its own history and agent instance
- **Auto-named tabs** — new chats start as "unknown" and are automatically renamed from your first message
- **Full agentic loop** — powered by `@anthropic-ai/claude-agent-sdk`; Claude autonomously uses tools to complete multi-step tasks
- **Streaming responses** — see text and tool calls appear in real-time with animated thinking dots
- **Collapsible tool blocks** — every tool call shows its name, argument, and status (running / done / error); click to expand output
- **File context attachment** — click `+` to search and attach workspace files; their contents are injected into the message as context
- **@-mention autocomplete** — type `@filename` to search and inline-reference files
- **Expand-upward input** — the query bar grows as you type with no scrollbar; the messages area compresses to give it room
- **Stop button** — cancel any in-progress agent run
- **Model selection** — switch between Opus, Sonnet, or Haiku
- **Quick-start suggestion chips** — one-click prompts for common developer tasks

## Setup

1. Install the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) and make sure `claude` is on your PATH
2. Load the extension in VS Code (see **Development** below)
3. Click the Claune Code icon in the Activity Bar
4. Click **⚙** and paste your Anthropic API key
5. Start chatting

You can also set the API key via the Command Palette: `Ctrl+Shift+P` → **Claune Code: Set API Key**.

## Usage

| Action | How |
|--------|-----|
| Send message | `Enter` |
| New line in input | `Shift+Enter` |
| Attach a file | Click `+`, type to search, select |
| Remove attachment | Click `×` on the chip |
| Mention a file inline | Type `@` and start typing |
| New conversation tab | Click `＋` in the tab strip |
| Rename a tab | Click the tab title and type |
| Close a tab | Click `×` on the tab (when 2+ tabs open) |
| Stop agent | Click **■** in the toolbar |
| Clear conversation | Click **↺** in the toolbar |
| Settings | Click **⚙** in the toolbar |
| Open panel | `Cmd+Shift+C` / `Ctrl+Shift+C` |

### Built-in suggestion chips

| Chip | Prompt |
|------|--------|
| Explore workspace | Lists and explains the project structure |
| Find TODOs | Finds all TODO / FIXME / HACK comments |
| Explain project | Architecture walkthrough |
| Review code | Bug and code smell review |
| Write unit tests | Generates tests for core functions |
| Draft commit message | Writes a commit message from staged changes |
| Security audit | Scans for vulnerabilities and exposed secrets |
| Generate README | Creates a full README with setup and usage |

## Development

```bash
git clone <repo>
cd claune-code-vscode
npm install
node esbuild.js          # builds both extension and React webview
```

Press `F5` in VS Code to launch the Extension Development Host.

For watch mode (rebuilds on every save):

```bash
node esbuild.js --watch
```

## Architecture

```
src/
├── extension.ts        Entry point — registers the sidebar WebviewViewProvider and commands
├── ChatPanel.ts        WebviewViewProvider — manages per-conversation AgentRunners,
│                       handles IPC with the webview, reads attached file contents
├── AgentRunner.ts      Drives the Claude Code CLI via @anthropic-ai/claude-agent-sdk;
│                       streams SDKMessage events and translates them to StreamEvents
└── types.ts            Shared TypeScript types (StreamEvent, ToolEmitter)

webview-src/            React source (compiled → webview/chat.js by esbuild)
├── index.tsx           createRoot entry point
└── App.tsx             Full UI — useReducer state machine, all components inline

webview/
├── index.html          Minimal HTML shell (CSP, CSS/JS URI injection)
├── style.css           VS Code CSS variable theming
└── chat.js             [generated] React bundle output
```

### Message flow

```
User types → React dispatch → vscode.postMessage(sendMessage)
  → ChatPanel.ts reads attachments, builds fullMessage
  → AgentRunner.run(fullMessage) → claude CLI subprocess
  → SDK streams SDKMessage events → StreamEvent callbacks
  → ChatPanel._post(streamEvent) → webview window.message
  → React dispatch → reducer → re-render
```

### Key dependencies

| Package | Role |
|---------|------|
| `@anthropic-ai/claude-agent-sdk` | Drives the `claude` CLI as a subprocess; provides `query()` async generator |
| `@anthropic-ai/sdk` | Anthropic API types |
| `react` / `react-dom` | Webview UI |
| `esbuild` | Bundles the extension (CJS/Node) and webview (IIFE/browser) |

## Supported Models

| Model | Description |
|-------|-------------|
| `claude-opus-4-6` | Most capable (default) |
| `claude-sonnet-4-6` | Balanced speed / quality |
| `claude-haiku-4-5-20251001` | Fastest |

## Requirements

- VS Code 1.85+
- Node.js 18+
- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) installed and authenticated
- Anthropic API key ([console.anthropic.com](https://console.anthropic.com/))
