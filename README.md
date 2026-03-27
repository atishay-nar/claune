# Claune Code — VS Code Extension

A VS Code sidebar extension that replicates the Claude Code experience, powered by the [Anthropic Agent SDK](https://github.com/anthropics/claude-agent-sdk). Claune drives the Claude Code CLI as a subprocess, giving you the full agentic loop — reading, writing, and editing files, running shell commands, and searching your codebase — directly from the VS Code sidebar.

## Features

- **Sidebar chat panel** — opens in the VS Code activity bar, always accessible
- **Session history panel** (`☰`) — browse, switch, and delete past conversations; all persisted across reloads
- **New session button** (`+`) in topbar — start a fresh conversation without opening the history panel
- **Agent mode selector** — choose Normal, Plan, or Think mode at the bottom of the input
- **Full agentic loop** — powered by `@anthropic-ai/claude-agent-sdk`; Claude autonomously uses tools to complete multi-step tasks (read, write, edit, bash, search)
- **Streaming responses** — text and tool calls appear in real-time with a live status chip that disappears when done
- **Tool error suppression** — recoverable errors (e.g. grep returning no matches) are hidden during runs and collapsed into an expandable toggle after
- **Markdown rendering** with syntax highlighting (highlight.js Dark+ palette) and per-block copy buttons
- **File attachment** — `+` to search workspace files, Browse button for files anywhere on disk, `◈` to attach the active editor file
- **`@`-mention autocomplete** — type `@` in the input to search and inline-reference files
- **API key modal** — prompts on first launch and re-prompts automatically on invalid key
- **Runtime indicator** — elapsed timer in the topbar while the agent is running
- **Princeton Orange** (`#E87722`) color scheme
- **Model selection** — switch between Opus 4.6, Sonnet 4.6, and Haiku 4.5

## Setup

### Prerequisites

- **Node.js 18+**
- **VS Code 1.85+**
- **Claude Code CLI** — install globally:
  ```bash
  npm install -g @anthropic-ai/claude-code
  ```
- **Anthropic API key** — get one at [console.anthropic.com](https://console.anthropic.com/)

### Quick start

```bash
git clone https://github.com/<user>/claune-code-vscode
cd claune-code-vscode
npm install
npm run compile        # builds the extension bundle and the React webview
code .                 # open in VS Code
```

Press **F5** in VS Code to launch the Extension Development Host. A new VS Code window opens with the extension loaded.

In the Extension Development Host window:
1. Click the **Claune Code icon** in the Activity Bar (left sidebar)
2. Enter your **Anthropic API key** when the modal appears
3. Start chatting

### Watch mode

Rebuilds automatically on every save — useful during development:

```bash
node esbuild.js --watch
```

After a rebuild, reload the Extension Development Host with `Ctrl+R` (or `Cmd+R` on Mac).

## Usage

| Action | How |
|--------|-----|
| Send message | `Enter` |
| New line in input | `Shift+Enter` |
| New session | Click `+` in topbar |
| Browse sessions | Click `☰` in topbar |
| Delete session | Open `☰` → hover item → `🗑` → confirm |
| Switch agent mode | Mode selector at bottom-left of input (Normal / Plan / Think) |
| Attach workspace file | Click `+` left of input, type to search, select |
| Browse any file on disk | Click `+` → **Browse** button |
| Attach active editor file | Click `◈` left of input |
| Mention a file inline | Type `@` then start typing the filename |
| Stop agent | Click **■** (appears while running) |
| Clear conversation | Click **↺** |
| Change model / API key | Click **⚙** in topbar |
| Open panel | `Cmd+Shift+C` / `Ctrl+Shift+C` |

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
├── style.css           VS Code CSS variable theming + Princeton color scheme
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
| `marked` + `marked-highlight` + `highlight.js` | Markdown rendering with syntax highlighting |
| `esbuild` | Bundles the extension (CJS/Node) and webview (IIFE/browser) |

## Supported models

| Model | Description |
|-------|-------------|
| `claude-opus-4-6` | Most capable (default) |
| `claude-sonnet-4-6` | Balanced speed / quality |
| `claude-haiku-4-5-20251001` | Fastest |

## Requirements

- VS Code 1.85+
- Node.js 18+
- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) installed (`npm install -g @anthropic-ai/claude-code`)
- Anthropic API key ([console.anthropic.com](https://console.anthropic.com/))
