import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AgentRunner } from './AgentRunner';
import { StreamEvent } from './types';
import { createNewPanel } from './extension';

function getNonce(): string {
  let text = '';
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return text;
}

export class ChatPanel {
  private readonly _panel: vscode.WebviewPanel;
  private _runner: AgentRunner | null = null;
  private _isRunning = false;

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly _id: string,
    title: string,
    private readonly _onDispose: () => void,
  ) {
    this._panel = vscode.window.createWebviewPanel(
      'claudeCode.chat',
      title,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [_extensionUri],
      }
    );

    this._panel.webview.html = this._buildHtml(this._panel.webview);
    this._panel.onDidDispose(() => {
      this._runner?.stop();
      this._onDispose();
    });

    this._panel.webview.onDidReceiveMessage(async (msg) => {
      switch (msg.type) {
        case 'sendMessage':
          await this._handleSendMessage(msg.text as string);
          break;

        case 'stopAgent':
          this._runner?.stop();
          break;

        case 'newTab':
          // Open a fresh panel tab
          createNewPanel(this._extensionUri);
          break;

        case 'clearChat':
          this._runner?.clearHistory();
          this._post({ type: 'chatCleared' });
          break;

        case 'getState': {
          const apiKey = this._getApiKey();
          const model = this._getModel();
          this._post({ type: 'state', hasKey: Boolean(apiKey), model, panelId: this._id });
          break;
        }

        case 'setApiKey':
          await vscode.workspace
            .getConfiguration('claudeCode')
            .update('apiKey', msg.value as string, vscode.ConfigurationTarget.Global);
          if (this._runner) {
            this._runner.setApiKey(msg.value as string);
          } else {
            this._runner = new AgentRunner(msg.value as string);
          }
          this._post({ type: 'apiKeySaved' });
          vscode.window.showInformationMessage('Claude Code: API key saved.');
          break;

        case 'setModel':
          await vscode.workspace
            .getConfiguration('claudeCode')
            .update('model', msg.value as string, vscode.ConfigurationTarget.Global);
          break;

        case 'searchFiles': {
          const query = (msg.query as string) ?? '';
          const pattern = query ? `**/*${query}*` : '**/*';
          const files = await vscode.workspace.findFiles(pattern, '**/node_modules/**', 15);
          this._post({ type: 'fileMatches', files: files.map(f => vscode.workspace.asRelativePath(f)) });
          break;
        }

        case 'setPanelTitle':
          this._panel.title = msg.title as string;
          break;
      }
    });

    // Init runner if key already set
    const apiKey = this._getApiKey();
    if (apiKey) {
      this._runner = new AgentRunner(apiKey);
    }

    // Send initial state to webview once it's ready
    // Small delay to allow the webview to load its script
    setTimeout(() => {
      const hasKey = Boolean(this._getApiKey());
      this._post({ type: 'state', hasKey, model: this._getModel(), panelId: this._id });
    }, 300);
  }

  reveal(): void {
    this._panel.reveal(vscode.ViewColumn.Active);
  }

  private async _handleSendMessage(text: string): Promise<void> {
    if (this._isRunning) return;

    const apiKey = this._getApiKey();
    if (!apiKey) {
      this._post({ type: 'error', text: 'No API key set. Click ⚙ to add your Anthropic API key.' });
      return;
    }

    if (!this._runner) {
      this._runner = new AgentRunner(apiKey);
    }

    this._isRunning = true;
    this._post({ type: 'agentStarted' });

    await this._runner.run(
      text,
      (event: StreamEvent) => this._post({ type: 'streamEvent', event }),
      this._getModel()
    );

    this._isRunning = false;
    this._post({ type: 'agentDone' });
  }

  private _post(msg: unknown): void {
    this._panel.webview.postMessage(msg);
  }

  private _getApiKey(): string {
    return vscode.workspace.getConfiguration('claudeCode').get<string>('apiKey', '');
  }

  private _getModel(): string {
    return vscode.workspace.getConfiguration('claudeCode').get<string>('model', 'claude-opus-4-6');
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
