import React, { useReducer, useEffect, useRef, useCallback, useState } from 'react';
import { marked } from 'marked';
import { markedHighlight } from 'marked-highlight';
import hljs from 'highlight.js';

// ─── Configure markdown renderer ──────────────────────────────────────────────
marked.use(markedHighlight({
  highlight(code, lang) {
    const language = hljs.getLanguage(lang) ? lang : 'plaintext';
    return hljs.highlight(code, { language }).value;
  },
}));
marked.use({ breaks: true, gfm: true });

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

type AgentMode = 'normal' | 'plan' | 'think';

interface AppState {
  convs: Record<string, Conv>;
  order: string[];
  activeId: string;
  counter: number;
  hasKey: boolean;
  model: string;
  mode: AgentMode;
  showSettings: boolean;
  showHistory: boolean;
  showApiKeyModal: boolean;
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
  | { type: 'ERROR_BANNER'; convId: string; text: string }
  | { type: 'AGENT_DONE'; convId: string }
  | { type: 'AGENT_STOPPED'; convId: string }
  | { type: 'CONV_CLEARED'; convId: string }
  | { type: 'SET_STATE'; hasKey: boolean; model: string }
  | { type: 'API_KEY_SAVED' }
  | { type: 'SET_MODE'; mode: AgentMode }
  | { type: 'FILE_MATCHES'; files: string[] }
  | { type: 'TOGGLE_SETTINGS' }
  | { type: 'MENTION_START'; start: number }
  | { type: 'MENTION_SEL'; idx: number }
  | { type: 'MENTION_CLEAR' }
  | { type: 'ADD_ATTACHMENT'; file: string }
  | { type: 'REMOVE_ATTACHMENT'; file: string }
  | { type: 'CLEAR_ATTACHMENTS' }
  | { type: 'TOGGLE_ATTACH_SEARCH' }
  | { type: 'CLOSE_ATTACH_SEARCH' }
  | { type: 'TOGGLE_HISTORY' }
  | { type: 'CLOSE_HISTORY' }
  | { type: 'RESTORE_CONVS'; convs: Record<string, Conv>; order: string[]; activeId: string; counter: number };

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
      return { ...state, counter, convs: { ...state.convs, [conv.id]: conv }, order: [...state.order, conv.id], activeId: conv.id, showHistory: false };
    }

    case 'SWITCH': return { ...state, activeId: action.id, showHistory: false };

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
          parts: [...msg.parts, { kind: 'tool', toolId: action.toolId, toolName: action.toolName, toolArg: action.toolArg, status: 'running' } as ToolPart],
        }))
      );
    }

    case 'TOOL_END':
      return updateConv(state, action.convId, c =>
        updateToolInConv(c, action.toolId, p => ({ ...p, status: 'done', output: action.output }))
      );

    case 'TOOL_ERROR':
      return updateConv(state, action.convId, c =>
        updateToolInConv(c, action.toolId, p => ({ ...p, status: 'error', error: action.error }))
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
      return { ...state, hasKey: action.hasKey, model: action.model, showApiKeyModal: !action.hasKey };

    case 'API_KEY_SAVED':
      return { ...state, showApiKeyModal: false, showSettings: false };

    case 'SET_MODE':
      return { ...state, mode: action.mode };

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

    case 'TOGGLE_HISTORY':
      return { ...state, showHistory: !state.showHistory };

    case 'CLOSE_HISTORY':
      return { ...state, showHistory: false };

    case 'RESTORE_CONVS': {
      // Reset running on all restored convs — the subprocess is gone after a reload
      const convs: Record<string, Conv> = {};
      for (const [id, conv] of Object.entries(action.convs)) {
        convs[id] = { ...conv, running: false };
      }
      return { ...state, convs, order: action.order, activeId: action.activeId, counter: action.counter };
    }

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
  mode: 'normal',
  showSettings: false,
  showHistory: false,
  showApiKeyModal: false,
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

// ─── Markdown text block with copy button ─────────────────────────────────────
function MarkdownBlock({ text, isUser }: { text: string; isUser: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  const html = isUser
    ? text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>')
    : marked.parse(text) as string;

  // Inject copy buttons into every <pre> block after render
  useEffect(() => {
    if (!ref.current) return;
    ref.current.querySelectorAll('pre').forEach(pre => {
      if (pre.querySelector('.copy-btn')) return; // already added
      const btn = document.createElement('button');
      btn.className = 'copy-btn';
      btn.textContent = 'Copy';
      btn.addEventListener('click', () => {
        const code = pre.querySelector('code')?.textContent ?? pre.textContent ?? '';
        navigator.clipboard.writeText(code).then(() => {
          btn.textContent = 'Copied!';
          setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
        }).catch(() => {
          vscode.postMessage({ type: 'copyToClipboard', text: code });
          btn.textContent = 'Copied!';
          setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
        });
      });
      pre.style.position = 'relative';
      pre.appendChild(btn);
    });
  });

  return <div ref={ref} className={isUser ? 'msg-text user-text' : 'msg-text markdown'} dangerouslySetInnerHTML={{ __html: html }} />;
}

// ─── Message component ─────────────────────────────────────────────────────────
function ChatMessage({ msg }: { msg: Msg }) {
  const [errorsOpen, setErrorsOpen] = useState(false);

  const toolParts = msg.parts.filter((p): p is ToolPart => p.kind === 'tool');
  const errorTools = toolParts.filter(p => p.status === 'error');
  const activeTool = msg.streaming
    ? [...toolParts].reverse().find(p => p.status === 'running')
    : undefined;

  const fullText = msg.parts.filter(p => p.kind === 'text').map(p => (p as TextPart).text).join('\n');

  const copyMessage = useCallback(() => {
    navigator.clipboard.writeText(fullText).catch(() => {
      vscode.postMessage({ type: 'copyToClipboard', text: fullText });
    });
  }, [fullText]);

  return (
    <div className={`message ${msg.role}`}>
      <div className="msg-header">
        {msg.role === 'assistant' && <span className="msg-role">Claune</span>}
        {msg.streaming && (
          <div className="thinking-dots">
            <div className="thinking-dot" />
            <div className="thinking-dot" />
            <div className="thinking-dot" />
          </div>
        )}
        {!msg.streaming && fullText && (
          <button className="msg-copy-btn" title="Copy message" onClick={copyMessage}>Copy</button>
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

        {/* Live status chip — visible only while streaming */}
        {activeTool && (
          <div className="tool-status">
            <span className="tool-status-icon">{TOOL_ICONS[activeTool.toolName] || '🔧'}</span>
            <span className="tool-status-label">{activeTool.toolName}</span>
            {activeTool.toolArg && <span className="tool-status-arg">{activeTool.toolArg}</span>}
          </div>
        )}

        {/* Tool issues — collapsed toggle, only shown after streaming ends */}
        {!msg.streaming && errorTools.length > 0 && (
          <div className="tool-issues">
            <button className="tool-issues-toggle" onClick={() => setErrorsOpen(o => !o)}>
              ⚠ {errorTools.length} tool issue{errorTools.length > 1 ? 's' : ''} {errorsOpen ? '▲' : '▼'}
            </button>
            {errorsOpen && (
              <div className="tool-issues-detail">
                {errorTools.map(p => (
                  <div key={p.toolId} className="tool-issue-row">
                    <span className="tool-issue-name">{TOOL_ICONS[p.toolName] || '🔧'} {p.toolName}{p.toolArg ? ` (${p.toolArg})` : ''}</span>
                    <span className="tool-issue-msg">{p.error}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Rendered content */}
        {msg.parts.map((part, i) => {
          if (part.kind === 'text')  return <MarkdownBlock key={i} text={part.text} isUser={msg.role === 'user'} />;
          if (part.kind === 'error') return <div key={i} className="error-banner">{part.text}</div>;
          return null;
        })}
      </div>
    </div>
  );
}

// ─── History panel ────────────────────────────────────────────────────────────
function HistoryPanel({ state, dispatch }: { state: AppState; dispatch: React.Dispatch<Action> }) {
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const isOnly = state.order.length <= 1;

  function confirmDelete(id: string) {
    dispatch({ type: 'CLOSE', id });
    vscode.postMessage({ type: 'closeConv', convId: id });
    setDeletingId(null);
  }

  return (
    <>
      <div id="history-backdrop" onClick={() => { dispatch({ type: 'CLOSE_HISTORY' }); setDeletingId(null); }} />
      <div id="history-panel">
        <div id="history-panel-header">
          <span id="history-panel-title">Sessions</span>
          <button id="btn-new-conv" onClick={() => {
            dispatch({ type: 'NEW_CONV' });
            dispatch({ type: 'CLOSE_HISTORY' });
          }}>+ New</button>
        </div>
        <div id="history-list">
          {state.order.map(id => {
            const conv = state.convs[id];
            const isActive = id === state.activeId;
            const lastMsg = conv.msgs[conv.msgs.length - 1];
            const firstPart = lastMsg?.parts.find(p => p.kind === 'text');
            const hint = firstPart?.kind === 'text' ? (firstPart as TextPart).text.slice(0, 45) : '';
            const isConfirming = deletingId === id;

            return (
              <div
                key={id}
                className={`history-item${isActive ? ' active' : ''}${isConfirming ? ' confirming' : ''}`}
              >
                {isConfirming ? (
                  <div className="history-item-confirm">
                    <span className="history-item-confirm-msg">Delete this session?</span>
                    <div className="history-item-confirm-btns">
                      <button className="history-confirm-yes" onClick={() => confirmDelete(id)}>Delete</button>
                      <button className="history-confirm-no" onClick={() => setDeletingId(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="history-item-body" onClick={() => dispatch({ type: 'SWITCH', id })}>
                      <div className="history-item-name">
                        {conv.name === 'unknown' ? 'New conversation' : conv.name}
                      </div>
                      {hint && <div className="history-item-hint">{hint}</div>}
                    </div>
                    {!isOnly && (
                      <button
                        className="history-item-delete"
                        title="Delete session"
                        onClick={e => { e.stopPropagation(); setDeletingId(id); }}
                      >×</button>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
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
        case 'fileBrowsed':
          for (const f of (msg.files as string[] || [])) {
            dispatch({ type: 'ADD_ATTACHMENT', file: f });
          }
          break;
        case 'activeFile':
          if (msg.path) dispatch({ type: 'ADD_ATTACHMENT', file: msg.path });
          break;
        case 'restoreConvs':
          if (msg.convs) {
            dispatch({ type: 'RESTORE_CONVS', convs: msg.convs, order: msg.order, activeId: msg.activeId, counter: msg.counter });
          }
          break;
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

  // Runtime timer
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!activeConv?.running) { setElapsed(0); return; }
    setElapsed(0);
    const start = Date.now();
    const id = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 500);
    return () => clearInterval(id);
  }, [activeConv?.running]);

  // Escape dismisses history panel
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && state.showHistory) dispatch({ type: 'CLOSE_HISTORY' });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [state.showHistory]);

  // Persist conversations whenever they change (debounced)
  useEffect(() => {
    const t = setTimeout(() => {
      vscode.postMessage({
        type: 'persistConvs',
        convs: state.convs,
        order: state.order,
        activeId: state.activeId,
        counter: state.counter,
      });
    }, 500);
    return () => clearTimeout(t);
  }, [state.convs, state.order, state.activeId, state.counter]);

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
    if (!state.hasKey) { dispatch({ type: 'SET_STATE', hasKey: false, model: state.model }); return; }
    const atts = state.attachments;
    dispatch({ type: 'USER_MSG', convId: state.activeId, text, attachments: atts });
    vscode.postMessage({ type: 'sendMessage', convId: state.activeId, text, attachments: atts, mode: state.mode });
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

      {/* ── API Key modal (blocks everything until key is provided) ────────── */}
      {state.showApiKeyModal && (
        <div id="api-key-modal">
          <div id="api-key-modal-box">
            <div id="api-key-modal-logo"><AnthropicLogo /></div>
            <h2>Welcome to Claune Code</h2>
            <p>Enter your Anthropic API key to get started. Your key is stored securely in VS Code settings.</p>
            <div id="api-key-modal-input-row">
              <input
                type="password"
                ref={apiKeyRef}
                placeholder="sk-ant-api03-..."
                autoComplete="off"
                spellCheck={false}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    const k = apiKeyRef.current?.value.trim();
                    if (k) vscode.postMessage({ type: 'setApiKey', value: k });
                  }
                }}
              />
              <button onClick={() => {
                const k = apiKeyRef.current?.value.trim();
                if (k) vscode.postMessage({ type: 'setApiKey', value: k });
              }}>Connect</button>
            </div>
            <p className="api-key-modal-hint">
              Get your key at <span className="api-key-link">console.anthropic.com</span>
            </p>
          </div>
        </div>
      )}

      {/* ── Topbar ─────────────────────────────────────────────────────────── */}
      <div id="topbar">
        <div id="topbar-left">
          <button
            id="btn-history"
            title="Session history"
            className={state.showHistory ? 'active' : ''}
            onClick={() => dispatch({ type: 'TOGGLE_HISTORY' })}
          >☰</button>
          <button
            id="btn-new-conv-topbar"
            title="New session"
            onClick={() => dispatch({ type: 'NEW_CONV' })}
          >+</button>
          <span id="topbar-conv-name">
            {activeConv?.name === 'unknown' ? 'New conversation' : (activeConv?.name ?? 'New conversation')}
          </span>
        </div>
        <div id="topbar-right">
          {activeConv?.running && (
            <span id="runtime-indicator">
              {elapsed >= 60
                ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`
                : `${elapsed}s`}
            </span>
          )}
          <button id="btn-settings" title="Settings"
            onClick={() => dispatch({ type: 'TOGGLE_SETTINGS' })}
          >⚙</button>
        </div>
      </div>

      {/* ── History panel overlay ──────────────────────────────────────────── */}
      {state.showHistory && (
        <HistoryPanel
          state={state}
          dispatch={dispatch}
        />
      )}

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
            <ChatMessage key={msg.id} msg={msg} />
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
                title={f}
                onMouseDown={e => { e.preventDefault(); dispatch({ type: 'ADD_ATTACHMENT', file: f }); }}
              >📄 {f.split('/').pop() || f.split('\\').pop() || f}<span className="mention-item-path">{f}</span></div>
            ))}
          </div>
        )}

        {/* Current attachment chips */}
        {state.attachments.length > 0 && (
          <div id="attachment-chips">
            {state.attachments.map(f => (
              <span key={f} className="attachment-chip" title={f}>
                📄 {f.split('/').pop() || f.split('\\').pop() || f}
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
              placeholder="Search files… (any path)"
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
            <button
              id="btn-browse-file"
              title="Browse for any file"
              onClick={() => vscode.postMessage({ type: 'browseFile' })}
            >Browse…</button>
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
          <button
            id="btn-active-file"
            title="Attach active editor file"
            onClick={() => vscode.postMessage({ type: 'getActiveFile' })}
          >◈</button>
          <textarea
            id="message-input"
            ref={inputRef}
            placeholder="Ask Claune…"
            rows={1}
            spellCheck={false}
            disabled={activeConv?.running}
            onKeyDown={handleKeyDown}
            onInput={() => { autoResize(); checkMention(); }}
          />
          <button id="btn-send" disabled={activeConv?.running} onClick={() => sendMessage()}>↑</button>
        </div>

        {/* Bottom bar — mode selector always visible, stop/clear when there are messages */}
        <div id="action-row">
          <div id="mode-selector">
            <button
              className={`mode-btn${state.mode === 'normal' ? ' active' : ''}`}
              title="Normal mode"
              onClick={() => dispatch({ type: 'SET_MODE', mode: 'normal' })}
            >Normal</button>
            <button
              className={`mode-btn${state.mode === 'plan' ? ' active' : ''}`}
              title="Plan mode — Claude describes what it would do without executing"
              onClick={() => dispatch({ type: 'SET_MODE', mode: 'plan' })}
            >Plan</button>
            <button
              className={`mode-btn${state.mode === 'think' ? ' active' : ''}`}
              title="Think mode — Extended reasoning before responding"
              onClick={() => dispatch({ type: 'SET_MODE', mode: 'think' })}
            >Think</button>
          </div>
          {hasMessages && (
            <div id="conv-actions">
              <button
                id="btn-stop"
                title="Stop agent"
                disabled={!activeConv?.running}
                onClick={() => vscode.postMessage({ type: 'stopAgent', convId: state.activeId })}
              >■ Stop</button>
              <button
                id="btn-clear"
                title="Clear conversation"
                onClick={() => vscode.postMessage({ type: 'clearConv', convId: state.activeId })}
              >↺ Clear</button>
            </div>
          )}
        </div>

      </div>
    </div>
  );
}
