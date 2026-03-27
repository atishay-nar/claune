// @ts-nocheck
(function () {
  'use strict';

  const vscode = acquireVsCodeApi();

  // ── DOM refs ──────────────────────────────────────────────────────────────
  const messagesEl      = document.getElementById('messages');
  const welcomeEl       = document.getElementById('welcome');
  const inputEl         = document.getElementById('message-input');
  const btnSend         = document.getElementById('btn-send');
  const btnStop         = document.getElementById('btn-stop');
  const btnClear        = document.getElementById('btn-clear');
  const btnNewTab       = document.getElementById('btn-new-tab');
  const btnSettings     = document.getElementById('btn-settings');
  const settingsPanel   = document.getElementById('settings-panel');
  const apiKeyInput     = document.getElementById('api-key-input');
  const btnSaveKey      = document.getElementById('btn-save-key');
  const modelSelect     = document.getElementById('model-select');
  const mentionDropdown = document.getElementById('mention-dropdown');
  const tabTitle        = document.getElementById('tab-title');

  // ── State ─────────────────────────────────────────────────────────────────
  let isRunning          = false;
  let currentAssistDiv   = null;
  let currentTextEl      = null;
  const toolBlocks       = new Map();   // toolId → { block, statusEl, bodyEl }
  let mentionStart       = -1;
  let mentionSelectedIdx = -1;
  let mentionFiles       = [];
  let chatCounter        = 0;           // for auto-naming cleared conversations

  // ── Init ──────────────────────────────────────────────────────────────────
  vscode.postMessage({ type: 'getState' });

  // ── Suggestion chips ──────────────────────────────────────────────────────
  document.querySelectorAll('.suggestion-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      inputEl.value = btn.dataset.prompt;
      autoResize();
      sendMessage();
    });
  });

  // ── Topbar controls ───────────────────────────────────────────────────────
  btnNewTab.addEventListener('click', () => vscode.postMessage({ type: 'newTab' }));

  btnClear.addEventListener('click', () => vscode.postMessage({ type: 'clearChat' }));

  btnStop.addEventListener('click', () => vscode.postMessage({ type: 'stopAgent' }));

  btnSettings.addEventListener('click', () => settingsPanel.classList.toggle('hidden'));

  btnSaveKey.addEventListener('click', () => {
    const k = apiKeyInput.value.trim();
    if (k) vscode.postMessage({ type: 'setApiKey', value: k });
  });

  modelSelect.addEventListener('change', () => {
    vscode.postMessage({ type: 'setModel', value: modelSelect.value });
  });

  // Tab title editable — sync to VS Code panel title on blur
  tabTitle.addEventListener('blur', () => {
    const t = tabTitle.textContent.trim() || 'Chat';
    tabTitle.textContent = t;
    vscode.postMessage({ type: 'setPanelTitle', title: t });
  });

  tabTitle.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); tabTitle.blur(); }
  });

  // ── Input ─────────────────────────────────────────────────────────────────
  btnSend.addEventListener('click', sendMessage);

  inputEl.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!mentionDropdown.classList.contains('hidden')) {
        selectMentionItem(mentionSelectedIdx >= 0 ? mentionSelectedIdx : 0);
      } else {
        sendMessage();
      }
      return;
    }
    if (!mentionDropdown.classList.contains('hidden')) {
      if (e.key === 'ArrowDown') { e.preventDefault(); mentionSelectedIdx = Math.min(mentionSelectedIdx + 1, mentionFiles.length - 1); renderMentionSel(); return; }
      if (e.key === 'ArrowUp')   { e.preventDefault(); mentionSelectedIdx = Math.max(mentionSelectedIdx - 1, 0); renderMentionSel(); return; }
      if (e.key === 'Escape')    { hideMentionDropdown(); return; }
    }
  });

  inputEl.addEventListener('input', () => {
    autoResize();
    checkMention();
  });

  function autoResize() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 160) + 'px';
  }

  function checkMention() {
    const text   = inputEl.value;
    const pos    = inputEl.selectionStart ?? text.length;
    const before = text.substring(0, pos);
    const atIdx  = before.lastIndexOf('@');

    if (atIdx !== -1 && !before.substring(atIdx + 1).includes(' ')) {
      mentionStart       = atIdx;
      mentionSelectedIdx = 0;
      vscode.postMessage({ type: 'searchFiles', query: before.substring(atIdx + 1) });
    } else {
      hideMentionDropdown();
      mentionStart = -1;
    }
  }

  // ── Send ──────────────────────────────────────────────────────────────────
  function sendMessage() {
    const text = inputEl.value.trim();
    if (!text || isRunning) return;
    appendUserMessage(text);
    vscode.postMessage({ type: 'sendMessage', text });
    inputEl.value = '';
    autoResize();
    hideMentionDropdown();
  }

  // ── Message rendering ─────────────────────────────────────────────────────
  function showMessages() { welcomeEl.classList.add('hidden'); }
  function scrollBottom() { messagesEl.scrollTop = messagesEl.scrollHeight; }

  function appendUserMessage(text) {
    showMessages();
    const div = document.createElement('div');
    div.className = 'message user';
    div.innerHTML = `
      <div class="msg-header"><span class="msg-role">You</span></div>
      <div class="msg-body"><div class="msg-text">${esc(text)}</div></div>`;
    messagesEl.appendChild(div);
    scrollBottom();
  }

  function startAssistantMessage() {
    showMessages();
    currentAssistDiv = document.createElement('div');
    currentAssistDiv.className = 'message assistant';
    currentAssistDiv.innerHTML = `
      <div class="msg-header">
        <span class="msg-role">Claude</span>
        <div class="thinking-dots" id="thinking">
          <div class="thinking-dot"></div>
          <div class="thinking-dot"></div>
          <div class="thinking-dot"></div>
        </div>
      </div>
      <div class="msg-body" id="msg-body"></div>`;
    messagesEl.appendChild(currentAssistDiv);
    currentTextEl = null;
    toolBlocks.clear();
    scrollBottom();
  }

  function ensureTextEl() {
    if (!currentTextEl) {
      currentTextEl = document.createElement('div');
      currentTextEl.className = 'msg-text';
      currentAssistDiv.querySelector('#msg-body').appendChild(currentTextEl);
    }
    return currentTextEl;
  }

  function appendText(text) {
    if (!currentAssistDiv) startAssistantMessage();
    ensureTextEl().textContent += text;
    scrollBottom();
  }

  const TOOL_ICONS = { Read:'📄', Write:'✍️', Edit:'✏️', Bash:'⚡', Glob:'🔍', Grep:'🔎', WebSearch:'🌐', WebFetch:'🔗', Agent:'🤖' };

  function onToolStart(ev) {
    if (!currentAssistDiv) startAssistantMessage();

    if (toolBlocks.has(ev.toolId)) {
      // Re-emit with parsed input — update the arg display
      if (ev.toolInput) {
        const { block } = toolBlocks.get(ev.toolId);
        const argEl = block.querySelector('.tool-arg');
        if (argEl) argEl.textContent = fmtArg(ev.toolName, ev.toolInput);
      }
      return;
    }

    const icon = TOOL_ICONS[ev.toolName] || '🔧';
    const argStr = ev.toolInput ? fmtArg(ev.toolName, ev.toolInput) : '…';

    const block = document.createElement('div');
    block.className = 'tool-block state-running';
    block.innerHTML = `
      <div class="tool-header">
        <span class="tool-icon">${icon}</span>
        <span class="tool-name">${esc(ev.toolName)}</span>
        <span class="tool-arg">${esc(argStr)}</span>
        <span class="tool-badge running" data-badge>running</span>
        <span class="tool-chevron">▶</span>
      </div>
      <div class="tool-body" data-body></div>`;

    block.querySelector('.tool-header').addEventListener('click', () => block.classList.toggle('expanded'));

    currentTextEl = null;  // Next text goes in a new div after tool block
    currentAssistDiv.querySelector('#msg-body').appendChild(block);
    toolBlocks.set(ev.toolId, { block, badgeEl: block.querySelector('[data-badge]'), bodyEl: block.querySelector('[data-body]') });
    scrollBottom();
  }

  function onToolEnd(ev) {
    const refs = toolBlocks.get(ev.toolId);
    if (!refs) return;
    refs.block.classList.replace('state-running', 'state-done');
    refs.badgeEl.textContent = 'done';
    refs.badgeEl.className = 'tool-badge done';
    if (ev.toolOutput) refs.bodyEl.textContent = ev.toolOutput;
    currentTextEl = null;
  }

  function onToolError(ev) {
    const refs = toolBlocks.get(ev.toolId);
    if (!refs) return;
    refs.block.classList.replace('state-running', 'state-error');
    refs.badgeEl.textContent = 'error';
    refs.badgeEl.className = 'tool-badge error';
    if (ev.error) { refs.bodyEl.textContent = `Error: ${ev.error}`; refs.block.classList.add('expanded'); }
    currentTextEl = null;
  }

  function finishAssistantMessage() {
    if (currentAssistDiv) {
      const dots = currentAssistDiv.querySelector('#thinking');
      if (dots) dots.remove();
    }
    currentAssistDiv = null;
    currentTextEl = null;
  }

  function showErrorBanner(text) {
    if (!currentAssistDiv) startAssistantMessage();
    const el = document.createElement('div');
    el.className = 'error-banner';
    el.textContent = text;
    currentAssistDiv.querySelector('#msg-body').appendChild(el);
    scrollBottom();
  }

  // ── Running state ─────────────────────────────────────────────────────────
  function setRunning(running) {
    isRunning = running;
    btnSend.disabled = running;
    btnStop.disabled = !running;
    inputEl.disabled = running;
    if (!running) inputEl.focus();
  }

  // ── @-mention dropdown ────────────────────────────────────────────────────
  function renderMentionDropdown(files) {
    mentionFiles = files;
    mentionDropdown.innerHTML = '';
    if (!files.length) { hideMentionDropdown(); return; }
    files.forEach((f, i) => {
      const item = document.createElement('div');
      item.className = 'mention-item' + (i === mentionSelectedIdx ? ' selected' : '');
      item.textContent = f;
      item.addEventListener('mousedown', e => { e.preventDefault(); selectMentionItem(i); });
      mentionDropdown.appendChild(item);
    });
    mentionDropdown.classList.remove('hidden');
  }

  function renderMentionSel() {
    mentionDropdown.querySelectorAll('.mention-item').forEach((el, i) => el.classList.toggle('selected', i === mentionSelectedIdx));
  }

  function selectMentionItem(idx) {
    const file = mentionFiles[idx];
    if (!file || mentionStart < 0) return;
    const text = inputEl.value;
    const pos  = inputEl.selectionStart ?? text.length;
    inputEl.value = text.substring(0, mentionStart) + '@' + file + ' ' + text.substring(pos);
    hideMentionDropdown();
    const newPos = mentionStart + 1 + file.length + 1;
    inputEl.setSelectionRange(newPos, newPos);
    inputEl.focus();
  }

  function hideMentionDropdown() { mentionDropdown.classList.add('hidden'); mentionFiles = []; mentionSelectedIdx = -1; }

  // ── Helpers ───────────────────────────────────────────────────────────────
  function esc(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function fmtArg(toolName, input) {
    switch (toolName) {
      case 'Read': case 'Write': case 'Edit': return input.file_path || '';
      case 'Bash':       return (input.command || '').substring(0, 70);
      case 'Glob':       return input.pattern || '';
      case 'Grep':       return input.pattern || '';
      case 'WebSearch':  return input.query || '';
      case 'WebFetch':   return input.url || '';
      default:           return '';
    }
  }

  // ── Extension message handler ─────────────────────────────────────────────
  window.addEventListener('message', e => {
    const msg = e.data;
    switch (msg.type) {

      case 'state':
        if (!msg.hasKey) settingsPanel.classList.remove('hidden');
        if (msg.model && modelSelect) modelSelect.value = msg.model;
        break;

      case 'agentStarted':
        setRunning(true);
        startAssistantMessage();
        break;

      case 'streamEvent': {
        const ev = msg.event;
        switch (ev.type) {
          case 'text_delta':  appendText(ev.text); break;
          case 'tool_start':  onToolStart(ev); break;
          case 'tool_end':    onToolEnd(ev); break;
          case 'tool_error':  onToolError(ev); break;
          case 'error':       showErrorBanner(ev.error || 'An error occurred'); break;
          case 'done':        finishAssistantMessage(); break;
        }
        break;
      }

      case 'agentDone':
        setRunning(false);
        finishAssistantMessage();
        break;

      case 'agentStopped':
        setRunning(false);
        finishAssistantMessage();
        break;

      case 'chatCleared':
        messagesEl.innerHTML = '';
        welcomeEl.classList.remove('hidden');
        chatCounter++;
        tabTitle.textContent = chatCounter > 1 ? `Chat ${chatCounter}` : 'Chat';
        break;

      case 'apiKeySaved':
        settingsPanel.classList.add('hidden');
        break;

      case 'fileMatches':
        renderMentionDropdown(msg.files || []);
        break;

      case 'error': {
        showMessages();
        const el = document.createElement('div');
        el.className = 'error-banner';
        el.textContent = msg.text || 'An error occurred';
        messagesEl.appendChild(el);
        scrollBottom();
        break;
      }
    }
  });

})();
