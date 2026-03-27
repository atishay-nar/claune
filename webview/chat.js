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
  const btnNewChat      = document.getElementById('btn-new-chat');
  const btnSettings     = document.getElementById('btn-settings');
  const settingsPanel   = document.getElementById('settings-panel');
  const apiKeyInput     = document.getElementById('api-key-input');
  const btnSaveKey      = document.getElementById('btn-save-key');
  const modelSelect     = document.getElementById('model-select');
  const mentionDropdown = document.getElementById('mention-dropdown');
  const contextInfo     = document.getElementById('context-info');

  // ── State ─────────────────────────────────────────────────────────────────
  let isRunning          = false;
  let currentAssistDiv   = null;   // current assistant message wrapper
  let currentTextEl      = null;   // current text node (pre element)
  const toolBlocks       = new Map(); // toolId → { block, statusEl, bodyEl }
  let mentionStart       = -1;     // index in input of the @ char
  let mentionSelectedIdx = -1;
  let mentionFiles       = [];

  // ── Init ──────────────────────────────────────────────────────────────────
  vscode.postMessage({ type: 'getState' });

  // ── Suggestion chips ──────────────────────────────────────────────────────
  document.querySelectorAll('.suggestion-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      inputEl.value = btn.dataset.prompt;
      sendMessage();
    });
  });

  // ── Header buttons ────────────────────────────────────────────────────────
  btnSettings.addEventListener('click', () => {
    settingsPanel.classList.toggle('hidden');
  });

  btnNewChat.addEventListener('click', () => {
    vscode.postMessage({ type: 'newChat' });
  });

  btnStop.addEventListener('click', () => {
    vscode.postMessage({ type: 'stopAgent' });
  });

  btnSaveKey.addEventListener('click', () => {
    const key = apiKeyInput.value.trim();
    if (!key) return;
    vscode.postMessage({ type: 'setApiKey', value: key });
  });

  modelSelect.addEventListener('change', () => {
    vscode.postMessage({ type: 'setModel', value: modelSelect.value });
  });

  // ── Input handling ────────────────────────────────────────────────────────
  btnSend.addEventListener('click', sendMessage);

  inputEl.addEventListener('keydown', (e) => {
    // Submit on Enter (without Shift)
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (mentionDropdown && !mentionDropdown.classList.contains('hidden')) {
        selectMentionItem(mentionSelectedIdx >= 0 ? mentionSelectedIdx : 0);
      } else {
        sendMessage();
      }
      return;
    }

    // Navigate mention dropdown
    if (!mentionDropdown.classList.contains('hidden')) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        mentionSelectedIdx = Math.min(mentionSelectedIdx + 1, mentionFiles.length - 1);
        renderMentionSelection();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        mentionSelectedIdx = Math.max(mentionSelectedIdx - 1, 0);
        renderMentionSelection();
        return;
      }
      if (e.key === 'Escape') {
        hideMentionDropdown();
        return;
      }
    }
  });

  inputEl.addEventListener('input', () => {
    // Auto-resize
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight, 140) + 'px';

    // @-mention detection
    const text = inputEl.value;
    const pos  = inputEl.selectionStart ?? text.length;
    const before = text.substring(0, pos);
    const atIdx  = before.lastIndexOf('@');

    if (atIdx !== -1 && !before.substring(atIdx + 1).includes(' ')) {
      const query = before.substring(atIdx + 1);
      mentionStart = atIdx;
      mentionSelectedIdx = 0;
      vscode.postMessage({ type: 'searchFiles', query });
    } else {
      hideMentionDropdown();
      mentionStart = -1;
    }
  });

  // ── Send message ──────────────────────────────────────────────────────────
  function sendMessage() {
    const raw = inputEl.value.trim();
    if (!raw || isRunning) return;

    appendUserMessage(raw);
    vscode.postMessage({ type: 'sendMessage', text: raw });

    inputEl.value = '';
    inputEl.style.height = 'auto';
    hideMentionDropdown();
  }

  // ── Message rendering ─────────────────────────────────────────────────────
  function appendUserMessage(text) {
    showMessages();
    const div = document.createElement('div');
    div.className = 'message user';
    div.innerHTML = `
      <div class="message-header">
        <span class="message-role">You</span>
      </div>
      <div class="message-body">
        <div class="message-text">${escHtml(text)}</div>
      </div>
    `;
    messagesEl.appendChild(div);
    scrollBottom();
  }

  function startAssistantMessage() {
    showMessages();
    currentAssistDiv = document.createElement('div');
    currentAssistDiv.className = 'message assistant';
    currentAssistDiv.innerHTML = `
      <div class="message-header">
        <span class="message-role">Claude</span>
        <div class="thinking-indicator" id="thinking">
          <div class="thinking-dot"></div>
          <div class="thinking-dot"></div>
          <div class="thinking-dot"></div>
        </div>
      </div>
      <div class="message-body" id="msg-body"></div>
    `;
    messagesEl.appendChild(currentAssistDiv);
    currentTextEl = null;
    toolBlocks.clear();
    scrollBottom();
  }

  function ensureTextEl() {
    if (!currentTextEl) {
      currentTextEl = document.createElement('div');
      currentTextEl.className = 'message-text';
      currentAssistDiv.querySelector('#msg-body').appendChild(currentTextEl);
    }
    return currentTextEl;
  }

  function appendText(text) {
    if (!currentAssistDiv) startAssistantMessage();
    const el = ensureTextEl();
    el.textContent += text;
    scrollBottom();
  }

  const TOOL_ICONS = {
    Read: '📄', Write: '✍️', Edit: '✏️', Bash: '⚡', Glob: '🔍', Grep: '🔎'
  };

  function onToolStart(ev) {
    if (!currentAssistDiv) startAssistantMessage();

    // If block already exists (re-emitted with input), update it
    if (toolBlocks.has(ev.toolId)) {
      if (ev.toolInput) {
        const { block } = toolBlocks.get(ev.toolId);
        const argEl = block.querySelector('.tool-arg');
        if (argEl) argEl.textContent = formatToolArg(ev.toolName, ev.toolInput);
      }
      return;
    }

    const icon = TOOL_ICONS[ev.toolName] || '🔧';
    const block = document.createElement('div');
    block.className = 'tool-block running';
    block.dataset.toolId = ev.toolId;

    const argStr = ev.toolInput ? formatToolArg(ev.toolName, ev.toolInput) : '…';

    block.innerHTML = `
      <div class="tool-header">
        <span class="tool-icon">${icon}</span>
        <span class="tool-name">${escHtml(ev.toolName)}</span>
        <span class="tool-arg">${escHtml(argStr)}</span>
        <span class="tool-status running" data-status>running</span>
        <span class="tool-chevron">▶</span>
      </div>
      <div class="tool-body" data-body></div>
    `;

    // Toggle expand on header click
    const header = block.querySelector('.tool-header');
    header.addEventListener('click', () => {
      block.classList.toggle('expanded');
    });

    const body = block.querySelector('[data-body]');
    // Reset text element so next text goes in a new div
    currentTextEl = null;

    currentAssistDiv.querySelector('#msg-body').appendChild(block);
    toolBlocks.set(ev.toolId, {
      block,
      statusEl: block.querySelector('[data-status]'),
      bodyEl: body,
    });
    scrollBottom();
  }

  function onToolEnd(ev) {
    const refs = toolBlocks.get(ev.toolId);
    if (!refs) return;

    refs.block.classList.remove('running');
    refs.block.classList.add('done');
    refs.statusEl.textContent = 'done';
    refs.statusEl.className = 'tool-status done';

    if (ev.toolOutput) {
      refs.bodyEl.textContent = ev.toolOutput;
    }
    // Reset text so subsequent response text goes in a new div
    currentTextEl = null;
  }

  function onToolError(ev) {
    const refs = toolBlocks.get(ev.toolId);
    if (!refs) return;

    refs.block.classList.remove('running');
    refs.block.classList.add('error');
    refs.statusEl.textContent = 'error';
    refs.statusEl.className = 'tool-status error';

    if (ev.error) {
      refs.bodyEl.textContent = `Error: ${ev.error}`;
      refs.block.classList.add('expanded');
    }
    currentTextEl = null;
  }

  function finishAssistantMessage() {
    if (currentAssistDiv) {
      const thinking = currentAssistDiv.querySelector('#thinking');
      if (thinking) thinking.remove();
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

  // ── UI helpers ────────────────────────────────────────────────────────────
  function setRunning(running) {
    isRunning = running;
    btnSend.disabled = running;
    btnStop.disabled = !running;
    inputEl.disabled = running;
    if (!running) inputEl.focus();
  }

  function showMessages() {
    welcomeEl.classList.add('hidden');
  }

  function scrollBottom() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function escHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatToolArg(toolName, input) {
    switch (toolName) {
      case 'Read':
      case 'Write':
      case 'Edit':
        return input.file_path || '';
      case 'Bash':
        return (input.command || '').substring(0, 60);
      case 'Glob':
        return input.pattern || '';
      case 'Grep':
        return input.pattern || '';
      default:
        return '';
    }
  }

  // ── @-mention dropdown ────────────────────────────────────────────────────
  function renderMentionDropdown(files) {
    mentionFiles = files;
    mentionDropdown.innerHTML = '';

    if (files.length === 0) {
      hideMentionDropdown();
      return;
    }

    files.forEach((file, idx) => {
      const item = document.createElement('div');
      item.className = 'mention-item' + (idx === mentionSelectedIdx ? ' selected' : '');
      item.innerHTML = `<span class="file-icon">📄</span><span>${escHtml(file)}</span>`;
      item.addEventListener('mousedown', (e) => {
        e.preventDefault(); // don't blur input
        selectMentionItem(idx);
      });
      mentionDropdown.appendChild(item);
    });

    mentionDropdown.classList.remove('hidden');
  }

  function renderMentionSelection() {
    const items = mentionDropdown.querySelectorAll('.mention-item');
    items.forEach((item, idx) => {
      item.classList.toggle('selected', idx === mentionSelectedIdx);
    });
  }

  function selectMentionItem(idx) {
    const file = mentionFiles[idx];
    if (!file || mentionStart < 0) return;

    const text = inputEl.value;
    const pos  = inputEl.selectionStart ?? text.length;
    inputEl.value = text.substring(0, mentionStart) + '@' + file + ' ' + text.substring(pos);
    hideMentionDropdown();

    // Position cursor after inserted mention
    const newPos = mentionStart + 1 + file.length + 1;
    inputEl.setSelectionRange(newPos, newPos);
    inputEl.focus();
  }

  function hideMentionDropdown() {
    mentionDropdown.classList.add('hidden');
    mentionFiles = [];
    mentionSelectedIdx = -1;
  }

  // ── Extension message handler ─────────────────────────────────────────────
  window.addEventListener('message', (e) => {
    const msg = e.data;

    switch (msg.type) {

      case 'state':
        if (!msg.hasKey) {
          settingsPanel.classList.remove('hidden');
          contextInfo.textContent = 'Set API key to start';
        }
        if (msg.model && modelSelect) {
          modelSelect.value = msg.model;
        }
        break;

      case 'agentStarted':
        setRunning(true);
        startAssistantMessage();
        break;

      case 'streamEvent': {
        const ev = msg.event;
        switch (ev.type) {
          case 'text_delta':
            appendText(ev.text);
            break;
          case 'tool_start':
            onToolStart(ev);
            break;
          case 'tool_end':
            onToolEnd(ev);
            break;
          case 'tool_error':
            onToolError(ev);
            break;
          case 'error':
            showErrorBanner(ev.error || 'An error occurred');
            break;
          case 'done':
            finishAssistantMessage();
            break;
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
        if (currentAssistDiv) {
          showErrorBanner('Stopped by user.');
        }
        break;

      case 'chatCleared':
        messagesEl.innerHTML = '';
        welcomeEl.classList.remove('hidden');
        contextInfo.textContent = '';
        break;

      case 'apiKeySaved':
        settingsPanel.classList.add('hidden');
        contextInfo.textContent = '';
        break;

      case 'fileMatches':
        renderMentionDropdown(msg.files || []);
        break;

      case 'error':
        showMessages();
        const errDiv = document.createElement('div');
        errDiv.className = 'error-banner';
        errDiv.textContent = msg.text || 'An error occurred';
        messagesEl.appendChild(errDiv);
        scrollBottom();
        break;
    }
  });

})();
