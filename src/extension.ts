import * as vscode from 'vscode';
import { ChatPanel } from './ChatPanel';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new ChatPanel(context.extensionUri);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      ChatPanel.viewType,
      provider,
      { webviewOptions: { retainContextWhenHidden: true } }
    ),

    vscode.commands.registerCommand('clauneCode.openChat', () => {
      vscode.commands.executeCommand('clauneCode.chatPanel.focus');
    }),

    vscode.commands.registerCommand('clauneCode.setApiKey', async () => {
      const key = await vscode.window.showInputBox({
        prompt: 'Enter your Anthropic API key',
        password: true,
        placeHolder: 'sk-ant-...',
        ignoreFocusOut: true,
      });
      if (key) {
        await vscode.workspace
          .getConfiguration('clauneCode')
          .update('apiKey', key, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage('Claune Code: API key saved.');
      }
    })
  );
}

export function deactivate(): void {}
