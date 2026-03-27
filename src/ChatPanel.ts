import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { AgentRunner } from './AgentRunner';
import { StreamEvent } from './types';

function getNonce(): string {
  let text = '';
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

export class ChatPanel implements vscode.WebviewViewProvider {
  public static readonly viewType = 'claudeCode.chatPanel';

  private _view?: vscode.WebviewView;
  private _runner: AgentRunner | null = null;
  private _isRunning = false;

  constructor(private readonly _extensionUri: vscode.Uri) {}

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
      switch (msg.type) {
        case 'sendMessage':
          await this._handleSendMessage(msg.text);
          break;

        case 'stopAgent':
          this._runner?.stop();
          break;

        case 'newChat':
          this._runner?.clearHistory();
          this._post({ type: 'chatCleared' });
          break;

        case 'getState': {
          const apiKey = this._getApiKey();
          const model = this._getModel();
          const hasKey = Boolean(apiKey);
          this._post({ type: 'state', hasKey, model });
          break;
        }

        case 'setApiKey':
          await vscode.workspace
            .getConfiguration('claudeCode')
            .update('apiKey', msg.value, vscode.ConfigurationTarget.Global);
          if (this._runner) {
            this._runner.setApiKey(msg.value);
          } else {
            this._runner = new AgentRunner(msg.value);
          }
          this._post({ type: 'apiKeySaved' });
          vscode.window.showInformationMessage('Claude Code: API key saved.');
          break;

        case 'setModel':
          await vscode.workspace
            .getConfiguration('claudeCode')
            .update('model', msg.value, vscode.ConfigurationTarget.Global);
          break;

        case 'searchFiles': {
          const query = (msg.query as string) ?? '';
          const pattern = query ? `**/*${query}*` : '**/*';
          const files = await vscode.workspace.findFiles(
            pattern,
            '**/node_modules/**',
            15
          );
          const relPaths = files.map(f => vscode.workspace.asRelativePath(f));
          this._post({ type: 'fileMatches', files: relPaths });
          break;
        }

        case 'readFile': {
          const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
          const filePath = vscode.Uri.file(
            path.isAbsolute(msg.path as string)
              ? msg.path as string
              : path.join(cwd, msg.path as string)
          );
          try {
            const doc = await vscode.workspace.openTextDocument(filePath);
            this._post({ type: 'fileContent', path: msg.path, content: doc.getText() });
          } catch {
            this._post({ type: 'fileContent', path: msg.path, content: null });
          }
          break;
        }
      }
    });

    // Initialize runner if key is already set
    const apiKey = this._getApiKey();
    if (apiKey) {
      this._runner = new AgentRunner(apiKey);
    }
  }

  // Called from extension.ts to trigger new chat command from command palette
  newChat(): void {
    this._runner?.clearHistory();
    this._post({ type: 'chatCleared' });
  }

  private async _handleSendMessage(text: string): Promise<void> {
    if (this._isRunning) return;

    const apiKey = this._getApiKey();
    if (!apiKey) {
      this._post({
        type: 'error',
        text: 'No API key set. Click ⚙ to add your Anthropic API key.',
      });
      return;
    }

    if (!this._runner) {
      this._runner = new AgentRunner(apiKey);
    }

    const model = this._getModel();
    this._isRunning = true;
    this._post({ type: 'agentStarted' });

    await this._runner.run(
      text,
      (event: StreamEvent) => this._post({ type: 'streamEvent', event }),
      model
    );

    this._isRunning = false;
    this._post({ type: 'agentDone' });
  }

  private _post(msg: unknown): void {
    this._view?.webview.postMessage(msg);
  }

  private _getApiKey(): string {
    return vscode.workspace
      .getConfiguration('claudeCode')
      .get<string>('apiKey', '');
  }

  private _getModel(): string {
    return vscode.workspace
      .getConfiguration('claudeCode')
      .get<string>('model', 'claude-opus-4-6');
  }

  private _buildHtml(webview: vscode.Webview): string {
    const htmlUri = vscode.Uri.joinPath(this._extensionUri, 'webview', 'index.html');
    let html = fs.readFileSync(htmlUri.fsPath, 'utf8');

    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'webview', 'style.css')
    );
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this._extensionUri, 'webview', 'chat.js')
    );
    const nonce = getNonce();

    html = html
      .replace(/\{\{CSS_URI\}\}/g, cssUri.toString())
      .replace(/\{\{JS_URI\}\}/g, jsUri.toString())
      .replace(/\{\{NONCE\}\}/g, nonce)
      .replace(/\{\{CSP_SOURCE\}\}/g, webview.cspSource);

    return html;
  }
}
