import * as vscode from 'vscode';
import { ChatPanel } from './ChatPanel';

// All open panel instances, keyed by a unique id
const panels = new Map<string, ChatPanel>();
let panelCounter = 0;

/** Create a new Claune Code editor-tab panel and register it. */
export function createNewPanel(extensionUri: vscode.Uri): ChatPanel {
  panelCounter++;
  const id = String(panelCounter);
  const title = panelCounter === 1 ? 'Claune Code' : `Claune Code #${panelCounter}`;

  const panel = new ChatPanel(extensionUri, id, title, () => {
    panels.delete(id);
  });

  panels.set(id, panel);
  return panel;
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('clauneCode.openChat', () => {
      // Reveal an existing panel if there is one, otherwise open a new one
      if (panels.size > 0) {
        const first = panels.values().next().value as ChatPanel;
        first.reveal();
      } else {
        createNewPanel(context.extensionUri);
      }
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
          .getConfiguration('claudeCode')
          .update('apiKey', key, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage('Claune Code: API key saved.');
      }
    })
  );
}

export function deactivate(): void {
  panels.clear();
}
