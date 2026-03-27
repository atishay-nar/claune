import * as vscode from 'vscode';
import { ChatPanel } from './ChatPanel';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ChatPanel(context.extensionUri);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      ChatPanel.viewType,
      provider,
      { webviewOptions: { retainContextWhenHidden: true } }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('claudeCode.newChat', () => {
      provider.newChat();
      vscode.commands.executeCommand('claudeCode.chatPanel.focus');
    }),

    vscode.commands.registerCommand('claudeCode.setApiKey', async () => {
      const key = await vscode.window.showInputBox({
        prompt: 'Enter your Anthropic API key',
        password: true,
        placeHolder: 'sk-ant-...',
        ignoreFocusOut: true,
      });
      if (key) {
        await vscode.workspace
          .getConfiguration('claudeCode')
          .update('apiKey', key, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage('Claude Code: API key saved.');
      }
    }),

    vscode.commands.registerCommand('claudeCode.stopAgent', () => {
      // Handled by webview stop button; this is a fallback command
      vscode.commands.executeCommand('claudeCode.chatPanel.focus');
    })
  );
}

export function deactivate(): void {
  // Nothing to clean up
}
