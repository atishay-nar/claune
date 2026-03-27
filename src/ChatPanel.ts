import * as vscode from 'vscode';
import * as fs from 'fs';
import { AgentRunner } from './AgentRunner';
import { StreamEvent } from './types';

function getNonce(): string {
  let text = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

export class ChatPanel implements vscode.WebviewViewProvider {
  public static readonly viewType = 'clauneCode.chatPanel';

  private _view?: vscode.WebviewView;
  private _runners = new Map<string, AgentRunner>();
  private _running = new Set<string>();
  private _statusBar: vscode.StatusBarItem;

  constructor(private readonly _context: vscode.ExtensionContext) {
    this._statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this._statusBar.command = 'clauneCode.openChat';
    this._statusBar.text = '$(anthropic) Claune';
    this._statusBar.tooltip = 'Claune Code — click to open';
    this._statusBar.show();
    _context.subscriptions.push(this._statusBar);
  }

  private get _extensionUri() { return this._context.extensionUri; }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void {
    this._view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri],
    };
    webviewView.webview.html = this._buildHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      const convId: string = msg.convId ?? 'default';
      switch (msg.type) {
        case 'sendMessage':
          await this._handleSendMessage(convId, msg.text as string, (msg.attachments as string[]) || [], (msg.mode as 'normal' | 'plan' | 'think') || 'normal');
          break;

        case 'stopAgent':
          this._runners.get(convId)?.stop();
          this._running.delete(convId);
          this._post({ type: 'agentStopped', convId });
          this._setStatusIdle();
          break;

        case 'clearConv':
          this._runners.get(convId)?.clearHistory();
          this._post({ type: 'convCleared', convId });
          break;

        case 'closeConv':
          this._runners.get(convId)?.stop();
          this._runners.delete(convId);
          this._running.delete(convId);
          break;

        case 'getState': {
          const apiKey = this._getApiKey();
          this._post({ type: 'state', hasKey: Boolean(apiKey), model: this._getModel() });
          // Also send persisted conversations
          const saved = this._context.globalState.get<unknown>('claune.convs');
          if (saved) this._post({ type: 'restoreConvs', ...(saved as object) });
          break;
        }

        case 'setApiKey': {
          const key = msg.value as string;
          await vscode.workspace
            .getConfiguration('clauneCode')
            .update('apiKey', key, vscode.ConfigurationTarget.Global);
          for (const runner of this._runners.values()) {
            runner.setApiKey(key);
          }
          this._post({ type: 'apiKeySaved' });
          vscode.window.showInformationMessage('Claune Code: API key saved.');
          break;
        }

        case 'setModel':
          await vscode.workspace
            .getConfiguration('clauneCode')
            .update('model', msg.value as string, vscode.ConfigurationTarget.Global);
          break;

        case 'searchFiles': {
          const query = (msg.query as string) ?? '';
          const pattern = query ? `**/*${query}*` : '**/*';
          const files = await vscode.workspace.findFiles(pattern, '**/node_modules/**', 15);
          this._post({ type: 'fileMatches', files: files.map(f => f.fsPath) });
          break;
        }

        case 'browseFile': {
          const uris = await vscode.window.showOpenDialog({
            canSelectMany: true,
            openLabel: 'Add as Context',
            title: 'Select files to add as context',
          });
          if (uris && uris.length > 0) {
            this._post({ type: 'fileBrowsed', files: uris.map(u => u.fsPath) });
          }
          break;
        }

        case 'getActiveFile': {
          const path = vscode.window.activeTextEditor?.document.uri.fsPath;
          this._post({ type: 'activeFile', path: path ?? null });
          break;
        }

        case 'persistConvs': {
          await this._context.globalState.update('claune.convs', {
            convs: msg.convs,
            order: msg.order,
            activeId: msg.activeId,
            counter: msg.counter,
          });
          break;
        }

        case 'copyToClipboard': {
          await vscode.env.clipboard.writeText(msg.text as string);
          break;
        }
      }
    });

    // Send initial state once webview is ready
    setTimeout(() => {
      this._post({ type: 'state', hasKey: Boolean(this._getApiKey()), model: this._getModel() });
      const saved = this._context.globalState.get<unknown>('claune.convs');
      if (saved) this._post({ type: 'restoreConvs', ...(saved as object) });
    }, 300);
  }

  private async _handleSendMessage(convId: string, text: string, attachments: string[] = [], mode: 'normal' | 'plan' | 'think' = 'normal'): Promise<void> {
    if (this._running.has(convId)) return;

    const apiKey = this._getApiKey();
    if (!apiKey) {
      this._post({ type: 'state', hasKey: false, model: this._getModel() });
      return;
    }

    if (!this._runners.has(convId)) {
      this._runners.set(convId, new AgentRunner(apiKey));
    }

    // Build message — prepend attached file contents as context
    let fullMessage = text;
    if (attachments.length > 0) {
      const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
      const parts: string[] = [];
      for (const filePath of attachments) {
        try {
          const isAbsolute = filePath.startsWith('/') || /^[A-Za-z]:[\\\/]/.test(filePath);
          const uri = isAbsolute ? vscode.Uri.file(filePath) : (wsRoot ? vscode.Uri.joinPath(wsRoot, filePath) : vscode.Uri.file(filePath));
          const bytes = await vscode.workspace.fs.readFile(uri);
          parts.push(`<file path="${filePath}">\n${Buffer.from(bytes).toString('utf8')}\n</file>`);
        } catch { /* skip unreadable files */ }
      }
      if (parts.length > 0) {
        fullMessage = `<context>\n${parts.join('\n\n')}\n</context>\n\n${text}`;
      }
    }

    this._running.add(convId);
    this._post({ type: 'agentStarted', convId });
    this._setStatusRunning();

    await this._runners.get(convId)!.run(
      fullMessage,
      (event: StreamEvent) => {
        if (event.type === 'auth_error') {
          this._post({ type: 'state', hasKey: false, model: this._getModel() });
        } else {
          this._post({ type: 'streamEvent', convId, event });
        }
      },
      this._getModel(),
      mode
    );

    this._running.delete(convId);
    this._post({ type: 'agentDone', convId });
    if (this._running.size === 0) this._setStatusIdle();
  }

  private _setStatusRunning(): void {
    this._statusBar.text = '$(loading~spin) Claune thinking…';
    this._statusBar.tooltip = 'Claune Code — agent is running';
  }

  private _setStatusIdle(): void {
    this._statusBar.text = '$(anthropic) Claune';
    this._statusBar.tooltip = 'Claune Code — click to open';
  }

  private _post(msg: unknown): void {
    this._view?.webview.postMessage(msg);
  }

  private _getApiKey(): string {
    return vscode.workspace.getConfiguration('clauneCode').get<string>('apiKey', '');
  }

  private _getModel(): string {
    return vscode.workspace.getConfiguration('clauneCode').get<string>('model', 'claude-opus-4-6');
  }

  private _buildHtml(webview: vscode.Webview): string {
    const htmlPath = vscode.Uri.joinPath(this._extensionUri, 'webview', 'index.html');
    let html = fs.readFileSync(htmlPath.fsPath, 'utf8');

    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'webview', 'style.css'));
    const jsUri  = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, 'webview', 'chat.js'));
    const nonce  = getNonce();

    return html
      .replace(/\{\{CSS_URI\}\}/g, cssUri.toString())
      .replace(/\{\{JS_URI\}\}/g, jsUri.toString())
      .replace(/\{\{NONCE\}\}/g, nonce)
      .replace(/\{\{CSP_SOURCE\}\}/g, webview.cspSource);
  }
}
