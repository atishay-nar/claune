import React, { useReducer, useEffect, useRef } from 'react';

// ─── VS Code API ───────────────────────────────────────────────────────────────
declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };
const vscode = acquireVsCodeApi();

// ─── Types ─────────────────────────────────────────────────────────────────────
type ToolStatus = 'running' | 'done' | 'error';

interface TextPart  { kind: 'text';  text: string; }
interface ErrorPart { kind: 'error'; text: string; }
interface ToolPart  {
  kind: 'tool';
  toolId: string;
  toolName: string;
  toolArg: string;
  status: ToolStatus;
  output?: string;
  error?: string;
  expanded: boolean;
}
type MsgPart = TextPart | ToolPart | ErrorPart;

interface Msg {
  id: string;
  role: 'user' | 'assistant';
  parts: MsgPart[];
  streaming: boolean;
  attachments?: string[];
}

interface Conv {
  id: string;
  name: string;
  msgs: Msg[];
  running: boolean;
}

interface AppState {
  convs: Record<string, Conv>;
  order: string[];
  activeId: string;
  counter: number;
  hasKey: boolean;
  model: string;
  showSettings: boolean;
  mentionFiles: string[];
  mentionStart: number;
  mentionSelIdx: number;
  attachments: string[];
  showAttachSearch: boolean;
}

type Action =
  | { type: 'NEW_CONV' }
  | { type: 'SWITCH'; id: string }
  | { type: 'RENAME'; id: string; name: string }
  | { type: 'CLOSE'; id: string }
  | { type: 'USER_MSG'; convId: string; text: string; attachments: string[] }
  | { type: 'AGENT_STARTED'; convId: string }
  | { type: 'TEXT_DELTA'; convId: string; text: string }
  | { type: 'TOOL_START'; convId: string; toolId: string; toolName: string; toolArg: string }
  | { type: 'TOOL_END'; convId: string; toolId: string; output: string }
  | { type: 'TOOL_ERROR'; convId: string; toolId: string; error: string }
  | { type: 'TOOL_TOGGLE'; convId: string; toolId: string }
  | { type: 'ERROR_BANNER'; convId: string; text: string }
  | { type: 'AGENT_DONE'; convId: string }
  | { type: 'AGENT_STOPPED'; convId: string }
  | { type: 'CONV_CLEARED'; convId: string }
  | { type: 'SET_STATE'; hasKey: boolean; model: string }
  | { type: 'API_KEY_SAVED' }
  | { type: 'FILE_MATCHES'; files: string[] }
  | { type: 'TOGGLE_SETTINGS' }
  | { type: 'MENTION_START'; start: number }
  | { type: 'MENTION_SEL'; idx: number }
  | { type: 'MENTION_CLEAR' }
  | { type: 'ADD_ATTACHMENT'; file: string }
  | { type: 'REMOVE_ATTACHMENT'; file: string }
  | { type: 'CLEAR_ATTACHMENTS' }
  | { type: 'TOGGLE_ATTACH_SEARCH' }
  | { type: 'CLOSE_ATTACH_SEARCH' };

// ─── Helpers ───────────────────────────────────────────────────────────────────
let _id = 0;
const genId = () => `m${++_id}`;

function makeConv(counter: number): Conv {
  return { id: `conv-${counter}`, name: 'unknown', msgs: [], running: false };
}

function updateConv(state: AppState, convId: string, fn: (c: Conv) => Conv): AppState {
  const conv = state.convs[convId];
  if (!conv) return state;
  return { ...state, convs: { ...state.convs, [convId]: fn(conv) } };
}

function updateLastMsg(conv: Conv, fn: (m: Msg) => Msg): Conv {
  if (!conv.msgs.length) return conv;
  const msgs = [...conv.msgs];
  msgs[msgs.length - 1] = fn(msgs[msgs.length - 1]);
  return { ...conv, msgs };
}

function updateToolInConv(conv: Conv, toolId: string, fn: (p: ToolPart) => ToolPart): Conv {
  const msgs = conv.msgs.map(msg => ({
    ...msg,
    parts: msg.parts.map(p =>
      p.kind === 'tool' && p.toolId === toolId ? fn(p) : p
    ) as MsgPart[],
  }));
  return { ...conv, msgs };
}

function fmtArg(toolName: string, input: Record<string, string>): string {
  switch (toolName) {
    case 'Read': case 'Write': case 'Edit': return input.file_path || '';
    case 'Bash':      return (input.command || '').substring(0, 70);
    case 'Glob':      return input.pattern || '';
    case 'Grep':      return input.pattern || '';
    case 'WebSearch': return input.query || '';
    case 'WebFetch':  return input.url || '';
    default:          return '';
  }
}

// ─── Reducer ───────────────────────────────────────────────────────────────────
function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {

    case 'NEW_CONV': {
      const counter = state.counter + 1;
      const conv = makeConv(counter);
      return { ...state, counter, convs: { ...state.convs, [conv.id]: conv }, order: [...state.order, conv.id], activeId: conv.id };
    }

    case 'SWITCH': return { ...state, activeId: action.id };

    case 'RENAME': return updateConv(state, action.id, c => ({ ...c, name: action.name }));

    case 'CLOSE': {
      if (state.order.length <= 1) return state;
      const order = state.order.filter(id => id !== action.id);
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { [action.id]: _removed, ...convs } = state.convs;
      return { ...state, convs, order, activeId: state.activeId === action.id ? order[0] : state.activeId };
    }

    case 'USER_MSG':
      return updateConv(state, action.convId, c => ({
        ...c,
        name: c.msgs.length === 0
          ? (action.text.length > 28 ? action.text.slice(0, 28).trimEnd() + '…' : action.text)
          : c.name,
        msgs: [...c.msgs, {
          id: genId(),
          role: 'user',
          parts: [{ kind: 'text', text: action.text }],
          streaming: false,
          attachments: action.attachments.length > 0 ? action.attachments : undefined,
        }],
      }));

    case 'AGENT_STARTED':
      return updateConv(state, action.convId, c => ({
        ...c,
        running: true,
        msgs: [...c.msgs, { id: genId(), role: 'assistant', parts: [], streaming: true }],
      }));

    case 'TEXT_DELTA':
      return updateConv(state, action.convId, c =>
        updateLastMsg(c, msg => {
          if (msg.role !== 'assistant') return msg;
          const parts = [...msg.parts];
          const last = parts[parts.length - 1];
          if (last?.kind === 'text') {
            parts[parts.length - 1] = { kind: 'text', text: last.text + action.text };
          } else {
            parts.push({ kind: 'text', text: action.text });
          }
          return { ...msg, parts };
        })
      );

    case 'TOOL_START': {
      const conv = state.convs[action.convId];
      const lastMsg = conv?.msgs[conv.msgs.length - 1];
      const exists = lastMsg?.parts.some(p => p.kind === 'tool' && (p as ToolPart).toolId === action.toolId);
      if (exists) {
        return updateConv(state, action.convId, c =>
          updateToolInConv(c, action.toolId, p => ({ ...p, toolArg: action.toolArg }))
        );
      }
      return updateConv(state, action.convId, c =>
        updateLastMsg(c, msg => ({
          ...msg,
          parts: [...msg.parts, { kind: 'tool', toolId: action.toolId, toolName: action.toolName, toolArg: action.toolArg, status: 'running', expanded: false } as ToolPart],
        }))
      );
    }

    case 'TOOL_END':
      return updateConv(state, action.convId, c =>
        updateToolInConv(c, action.toolId, p => ({ ...p, status: 'done', output: action.output }))
      );

    case 'TOOL_ERROR':
      return updateConv(state, action.convId, c =>
        updateToolInConv(c, action.toolId, p => ({ ...p, status: 'error', error: action.error, expanded: true }))
      );

    case 'TOOL_TOGGLE':
      return updateConv(state, action.convId, c =>
        updateToolInConv(c, action.toolId, p => ({ ...p, expanded: !p.expanded }))
      );

    case 'ERROR_BANNER':
      return updateConv(state, action.convId, c =>
        updateLastMsg(c, msg => ({ ...msg, parts: [...msg.parts, { kind: 'error', text: action.text }] }))
      );

    case 'AGENT_DONE':
    case 'AGENT_STOPPED':
      return updateConv(state, action.convId, c =>
        updateLastMsg({ ...c, running: false }, msg => ({ ...msg, streaming: false }))
      );

    case 'CONV_CLEARED':
      return updateConv(state, action.convId, c => ({ ...c, msgs: [], running: false }));

    case 'SET_STATE':
      return { ...state, hasKey: action.hasKey, model: action.model, showSettings: !action.hasKey };

    case 'API_KEY_SAVED':
      return { ...state, showSettings: false };

    case 'FILE_MATCHES':
      return { ...state, mentionFiles: action.files };

    case 'TOGGLE_SETTINGS':
      return { ...state, showSettings: !state.showSettings };

    case 'MENTION_START':
      return { ...state, mentionStart: action.start, mentionSelIdx: 0 };

    case 'MENTION_SEL':
      return { ...state, mentionSelIdx: action.idx };

    case 'MENTION_CLEAR':
      return { ...state, mentionFiles: [], mentionStart: -1, mentionSelIdx: -1 };

    case 'ADD_ATTACHMENT':
      return {
        ...state,
        attachments: state.attachments.includes(action.file)
          ? state.attachments
          : [...state.attachments, action.file],
        showAttachSearch: false,
        mentionFiles: [],
      };

    case 'REMOVE_ATTACHMENT':
      return { ...state, attachments: state.attachments.filter(f => f !== action.file) };

    case 'CLEAR_ATTACHMENTS':
      return { ...state, attachments: [] };

    case 'TOGGLE_ATTACH_SEARCH':
      return { ...state, showAttachSearch: !state.showAttachSearch, mentionFiles: [] };

    case 'CLOSE_ATTACH_SEARCH':
      return { ...state, showAttachSearch: false, mentionFiles: [] };

    default: return state;
  }
}

// ─── Initial state ─────────────────────────────────────────────────────────────
const firstConv = makeConv(1);
const initialState: AppState = {
  convs: { [firstConv.id]: firstConv },
  order: [firstConv.id],
  activeId: firstConv.id,
  counter: 1,
  hasKey: false,
  model: 'claude-opus-4-6',
  showSettings: false,
  mentionFiles: [],
  mentionStart: -1,
  mentionSelIdx: -1,
  attachments: [],
  showAttachSearch: false,
};

// ─── Suggestion chips ──────────────────────────────────────────────────────────
const SUGGESTIONS = [
  { label: 'Explore workspace',    prompt: 'What files are in this workspace? Give me an overview of the project structure.' },
  { label: 'Find TODOs',           prompt: 'Find all TODO, FIXME, and HACK comments in the codebase and summarize them.' },
  { label: 'Explain project',      prompt: 'Explain the overall architecture and structure of this project.' },
  { label: 'Review code',          prompt: 'Review the main source files for potential bugs, code smells, or improvements.' },
  { label: 'Write unit tests',     prompt: 'Write unit tests for the core functions in this project.' },
  { label: 'Draft commit message', prompt: 'Write a concise git commit message for my currently staged changes.' },
  { label: 'Security audit',       prompt: 'Scan the codebase for potential security vulnerabilities such as injection flaws, insecure dependencies, or exposed secrets.' },
  { label: 'Generate README',      prompt: 'Generate a comprehensive README.md for this project including setup instructions, usage, and project structure.' },
];

// ─── Tool icons ────────────────────────────────────────────────────────────────
const TOOL_ICONS: Record<string, string> = {
  Read: '📄', Write: '✍️', Edit: '✏️', Bash: '⚡',
  Glob: '🔍', Grep: '🔎', WebSearch: '🌐', WebFetch: '🔗', Agent: '🤖',
};

// ─── ToolBlock component ───────────────────────────────────────────────────────
function ToolBlock({ part, onToggle }: { part: ToolPart; onToggle: () => void }) {
  const icon = TOOL_ICONS[part.toolName] || '🔧';
  return (
    <div className={`tool-block state-${part.status}${part.expanded ? ' expanded' : ''}`}>
      <div className="tool-header" onClick={onToggle}>
        <span className="tool-icon">{icon}</span>
        <span className="tool-name">{part.toolName}</span>
        <span className="tool-arg">{part.toolArg || '…'}</span>
        <span className={`tool-badge ${part.status}`}>{part.status}</span>
        <span className="tool-chevron">▶</span>
      </div>
      {part.expanded && (
        <div className="tool-body">
          {part.output || (part.error ? `Error: ${part.error}` : '')}
        </div>
      )}
    </div>
  );
}

// ─── Message component ─────────────────────────────────────────────────────────
function ChatMessage({ msg, convId, dispatch }: { msg: Msg; convId: string; dispatch: React.Dispatch<Action> }) {
  return (
    <div className={`message ${msg.role}`}>
      <div className="msg-header">
        <span className="msg-role">{msg.role === 'user' ? 'You' : 'Claune'}</span>
        {msg.streaming && (
          <div className="thinking-dots">
            <div className="thinking-dot" />
            <div className="thinking-dot" />
            <div className="thinking-dot" />
          </div>
        )}
      </div>
      <div className="msg-body">
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="msg-attachments">
            {msg.attachments.map(f => (
              <span key={f} className="msg-attachment-chip">📄 {f.split('/').pop()}</span>
            ))}
          </div>
        )}
        {msg.parts.map((part, i) => {
          if (part.kind === 'text')  return <div key={i} className="msg-text">{part.text}</div>;
          if (part.kind === 'error') return <div key={i} className="error-banner">{part.text}</div>;
          if (part.kind === 'tool')  return (
            <ToolBlock
              key={part.toolId}
              part={part}
              onToggle={() => dispatch({ type: 'TOOL_TOGGLE', convId, toolId: part.toolId })}
            />
          );
          return null;
        })}
      </div>
    </div>
  );
}

// ─── Anthropic-style splash logo ───────────────────────────────────────────────
function AnthropicLogo() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="currentColor" width="54" height="54" aria-hidden="true">
      <g transform="translate(50 50)">
        <ellipse cx="0" cy="-27" rx="9" ry="18" transform="rotate(0 0 0)" />
        <ellipse cx="0" cy="-27" rx="9" ry="18" transform="rotate(60 0 0)" />
        <ellipse cx="0" cy="-27" rx="9" ry="18" transform="rotate(120 0 0)" />
        <ellipse cx="0" cy="-27" rx="9" ry="18" transform="rotate(180 0 0)" />
        <ellipse cx="0" cy="-27" rx="9" ry="18" transform="rotate(240 0 0)" />
        <ellipse cx="0" cy="-27" rx="9" ry="18" transform="rotate(300 0 0)" />
      </g>
    </svg>
  );
}

// ─── Main App ──────────────────────────────────────────────────────────────────
export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const inputRef       = useRef<HTMLTextAreaElement>(null);
  const messagesRef    = useRef<HTMLDivElement>(null);
  const apiKeyRef      = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const activeIdRef    = useRef(state.activeId);

  const activeConv  = state.convs[state.activeId];
  const hasMessages = (activeConv?.msgs.length ?? 0) > 0;

  useEffect(() => { activeIdRef.current = state.activeId; });

  // Handle messages from the extension
  useEffect(() => {
    const handler = (e: MessageEvent) => {
      const msg = e.data;
      const convId: string = msg.convId ?? activeIdRef.current;
      switch (msg.type) {
        case 'state':        dispatch({ type: 'SET_STATE', hasKey: msg.hasKey, model: msg.model }); break;
        case 'agentStarted': dispatch({ type: 'AGENT_STARTED', convId }); break;
        case 'streamEvent': {
          const ev = msg.event;
          switch (ev.type) {
            case 'text_delta': dispatch({ type: 'TEXT_DELTA', convId, text: ev.text }); break;
            case 'tool_start': dispatch({ type: 'TOOL_START', convId, toolId: ev.toolId, toolName: ev.toolName, toolArg: ev.toolInput ? fmtArg(ev.toolName, ev.toolInput) : '…' }); break;
            case 'tool_end':   dispatch({ type: 'TOOL_END',   convId, toolId: ev.toolId, output: ev.toolOutput || '' }); break;
            case 'tool_error': dispatch({ type: 'TOOL_ERROR', convId, toolId: ev.toolId, error: ev.error || '' }); break;
            case 'error':      dispatch({ type: 'ERROR_BANNER', convId, text: ev.error || 'An error occurred' }); break;
          }
          break;
        }
        case 'agentDone':    dispatch({ type: 'AGENT_DONE',    convId }); break;
        case 'agentStopped': dispatch({ type: 'AGENT_STOPPED', convId }); break;
        case 'convCleared':  dispatch({ type: 'CONV_CLEARED',  convId }); break;
        case 'apiKeySaved':  dispatch({ type: 'API_KEY_SAVED' }); break;
        case 'fileMatches':  dispatch({ type: 'FILE_MATCHES', files: msg.files || [] }); break;
        case 'error':        dispatch({ type: 'ERROR_BANNER', convId: activeIdRef.current, text: msg.text || 'An error occurred' }); break;
      }
    };
    window.addEventListener('message', handler);
    return () => window.removeEventListener('message', handler);
  }, []);

  useEffect(() => { vscode.postMessage({ type: 'getState' }); }, []);

  // Scroll to bottom on new content
  useEffect(() => {
    if (messagesRef.current) {
      messagesRef.current.scrollTop = messagesRef.current.scrollHeight;
    }
  });

  // Focus input when idle or on tab switch
  useEffect(() => {
    if (!activeConv?.running) inputRef.current?.focus();
  }, [state.activeId, activeConv?.running]);

  // Auto-focus the attach search input when it opens
  useEffect(() => {
    if (state.showAttachSearch) {
      setTimeout(() => attachInputRef.current?.focus(), 30);
    }
  }, [state.showAttachSearch]);

  // ── Textarea helpers ─────────────────────────────────────────────────────────
  function autoResize() {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }

  // ── @-mention ────────────────────────────────────────────────────────────────
  function checkMention() {
    if (state.showAttachSearch) return;
    const el = inputRef.current;
    if (!el) return;
    const before = el.value.substring(0, el.selectionStart ?? el.value.length);
    const atIdx = before.lastIndexOf('@');
    if (atIdx !== -1 && !before.substring(atIdx + 1).includes(' ')) {
      dispatch({ type: 'MENTION_START', start: atIdx });
      vscode.postMessage({ type: 'searchFiles', query: before.substring(atIdx + 1) });
    } else {
      dispatch({ type: 'MENTION_CLEAR' });
    }
  }

  function selectMention(idx: number) {
    const file = state.mentionFiles[idx];
    const el = inputRef.current;
    if (!file || state.mentionStart < 0 || !el) return;
    const pos = el.selectionStart ?? el.value.length;
    el.value = el.value.substring(0, state.mentionStart) + '@' + file + ' ' + el.value.substring(pos);
    dispatch({ type: 'MENTION_CLEAR' });
    const newPos = state.mentionStart + 1 + file.length + 1;
    el.setSelectionRange(newPos, newPos);
    el.focus();
  }

  // ── Send message ─────────────────────────────────────────────────────────────
  function sendMessage(overrideText?: string) {
    const text = overrideText ?? inputRef.current?.value.trim();
    if (!text || !activeConv || activeConv.running) return;
    const atts = state.attachments;
    dispatch({ type: 'USER_MSG', convId: state.activeId, text, attachments: atts });
    vscode.postMessage({ type: 'sendMessage', convId: state.activeId, text, attachments: atts });
    if (!overrideText && inputRef.current) { inputRef.current.value = ''; autoResize(); }
    dispatch({ type: 'MENTION_CLEAR' });
    if (atts.length > 0) dispatch({ type: 'CLEAR_ATTACHMENTS' });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!state.showAttachSearch && state.mentionFiles.length > 0) {
        selectMention(state.mentionSelIdx >= 0 ? state.mentionSelIdx : 0);
      } else {
        sendMessage();
      }
      return;
    }
    if (!state.showAttachSearch && state.mentionFiles.length > 0) {
      if (e.key === 'ArrowDown') { e.preventDefault(); dispatch({ type: 'MENTION_SEL', idx: Math.min(state.mentionSelIdx + 1, state.mentionFiles.length - 1) }); }
      if (e.key === 'ArrowUp')   { e.preventDefault(); dispatch({ type: 'MENTION_SEL', idx: Math.max(state.mentionSelIdx - 1, 0) }); }
      if (e.key === 'Escape')    { dispatch({ type: 'MENTION_CLEAR' }); }
    }
  }

  // ─── Render ──────────────────────────────────────────────────────────────────
  return (
    <div id="app">

      {/* ── Topbar ─────────────────────────────────────────────────────────── */}
      <div id="topbar">
        <div id="tab-strip">
          {state.order.map(id => {
            const conv = state.convs[id];
            const isActive = id === state.activeId;
            return (
              <div
                key={id}
                className={`tab${isActive ? ' active' : ''}`}
                onClick={() => dispatch({ type: 'SWITCH', id })}
              >
                <span
                  className="tab-title"
                  contentEditable
                  suppressContentEditableWarning
                  onBlur={e => {
                    const name = e.currentTarget.textContent?.trim() || conv.name;
                    dispatch({ type: 'RENAME', id, name });
                  }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLElement).blur(); } }}
                  onClick={e => { if (!isActive) { e.stopPropagation(); dispatch({ type: 'SWITCH', id }); } else { e.stopPropagation(); } }}
                >
                  {conv.name}
                </span>
                {state.order.length > 1 && (
                  <span
                    className="tab-close"
                    onClick={e => {
                      e.stopPropagation();
                      vscode.postMessage({ type: 'closeConv', convId: id });
                      dispatch({ type: 'CLOSE', id });
                    }}
                  >×</span>
                )}
              </div>
            );
          })}
          <button id="btn-new-tab" title="New conversation" onClick={() => dispatch({ type: 'NEW_CONV' })}>＋</button>
        </div>

        <div id="topbar-right">
          <button id="btn-clear" title="Clear this conversation"
            onClick={() => vscode.postMessage({ type: 'clearConv', convId: state.activeId })}
          >↺</button>
          <button id="btn-stop" title="Stop agent" disabled={!activeConv?.running}
            onClick={() => vscode.postMessage({ type: 'stopAgent', convId: state.activeId })}
          >■</button>
          <button id="btn-settings" title="Settings"
            onClick={() => dispatch({ type: 'TOGGLE_SETTINGS' })}
          >⚙</button>
        </div>
      </div>

      {/* ── Settings panel ─────────────────────────────────────────────────── */}
      {state.showSettings && (
        <div id="settings-panel">
          <div className="settings-row">
            <label htmlFor="api-key-input">API Key</label>
            <div className="settings-input-group">
              <input
                type="password"
                id="api-key-input"
                ref={apiKeyRef}
                placeholder="sk-ant-api03-..."
                autoComplete="off"
                spellCheck={false}
              />
              <button onClick={() => {
                const k = apiKeyRef.current?.value.trim();
                if (k) vscode.postMessage({ type: 'setApiKey', value: k });
              }}>Save</button>
            </div>
          </div>
          <div className="settings-row">
            <label htmlFor="model-select">Model</label>
            <select
              id="model-select"
              value={state.model}
              onChange={e => vscode.postMessage({ type: 'setModel', value: e.target.value })}
            >
              <option value="claude-opus-4-6">claude-opus-4-6 (most capable)</option>
              <option value="claude-sonnet-4-6">claude-sonnet-4-6 (balanced)</option>
              <option value="claude-haiku-4-5-20251001">claude-haiku-4-5 (fastest)</option>
            </select>
          </div>
          <p className="settings-hint">Your API key is stored in VS Code global settings and never logged.</p>
        </div>
      )}

      {/* ── Welcome or Messages ────────────────────────────────────────────── */}
      {!hasMessages ? (
        <div id="welcome">
          <div className="welcome-logo"><AnthropicLogo /></div>
          <h1>Claune Code</h1>
          <p className="welcome-sub">Your AI coding assistant</p>
          <div className="suggestion-grid">
            {SUGGESTIONS.map(({ label, prompt }) => (
              <button key={label} className="suggestion-chip" onClick={() => sendMessage(prompt)}>
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div id="messages" ref={messagesRef} role="log" aria-live="polite">
          {activeConv.msgs.map(msg => (
            <ChatMessage key={msg.id} msg={msg} convId={state.activeId} dispatch={dispatch} />
          ))}
        </div>
      )}

      {/* ── Input area ─────────────────────────────────────────────────────── */}
      <div id="input-area">

        {/* @-mention dropdown (only when attach search is closed) */}
        {!state.showAttachSearch && state.mentionFiles.length > 0 && (
          <div id="mention-dropdown" role="listbox">
            {state.mentionFiles.map((f, i) => (
              <div
                key={f}
                className={`mention-item${i === state.mentionSelIdx ? ' selected' : ''}`}
                onMouseDown={e => { e.preventDefault(); selectMention(i); }}
              >{f}</div>
            ))}
          </div>
        )}

        {/* Attach-search results dropdown */}
        {state.showAttachSearch && state.mentionFiles.length > 0 && (
          <div id="attach-dropdown" role="listbox">
            {state.mentionFiles.map((f, i) => (
              <div
                key={f}
                className={`mention-item${i === state.mentionSelIdx ? ' selected' : ''}`}
                onMouseDown={e => { e.preventDefault(); dispatch({ type: 'ADD_ATTACHMENT', file: f }); }}
              >📄 {f}</div>
            ))}
          </div>
        )}

        {/* Current attachment chips */}
        {state.attachments.length > 0 && (
          <div id="attachment-chips">
            {state.attachments.map(f => (
              <span key={f} className="attachment-chip">
                📄 {f.split('/').pop()}
                <span
                  className="attachment-chip-remove"
                  onClick={() => dispatch({ type: 'REMOVE_ATTACHMENT', file: f })}
                >×</span>
              </span>
            ))}
          </div>
        )}

        {/* File search input (shown when attach search is open) */}
        {state.showAttachSearch && (
          <div id="attach-search">
            <input
              id="attach-search-input"
              ref={attachInputRef}
              placeholder="Search workspace files…"
              autoComplete="off"
              spellCheck={false}
              onInput={e => {
                vscode.postMessage({ type: 'searchFiles', query: (e.target as HTMLInputElement).value });
                dispatch({ type: 'MENTION_SEL', idx: 0 });
              }}
              onKeyDown={e => {
                if (e.key === 'Escape') { dispatch({ type: 'CLOSE_ATTACH_SEARCH' }); }
                if (e.key === 'ArrowDown') { e.preventDefault(); dispatch({ type: 'MENTION_SEL', idx: Math.min(state.mentionSelIdx + 1, state.mentionFiles.length - 1) }); }
                if (e.key === 'ArrowUp')   { e.preventDefault(); dispatch({ type: 'MENTION_SEL', idx: Math.max(state.mentionSelIdx - 1, 0) }); }
                if (e.key === 'Enter' && state.mentionFiles.length > 0) {
                  e.preventDefault();
                  dispatch({ type: 'ADD_ATTACHMENT', file: state.mentionFiles[Math.max(state.mentionSelIdx, 0)] });
                }
              }}
            />
          </div>
        )}

        {/* Input row */}
        <div id="input-row">
          <button
            id="btn-add-context"
            title="Add file context"
            className={state.showAttachSearch ? 'active' : ''}
            onClick={() => dispatch({ type: 'TOGGLE_ATTACH_SEARCH' })}
          >+</button>
          <textarea
            id="message-input"
            ref={inputRef}
            placeholder="Ask Claune… (Enter to send · Shift+Enter for newline · @ to mention files)"
            rows={1}
            spellCheck={false}
            disabled={activeConv?.running}
            onKeyDown={handleKeyDown}
            onInput={() => { autoResize(); checkMention(); }}
          />
          <button id="btn-send" disabled={activeConv?.running} onClick={() => sendMessage()}>↑</button>
        </div>

      </div>
    </div>
  );
}
