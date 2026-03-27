import * as vscode from 'vscode';
import * as path from 'path';

export async function readTool(input: { file_path: string }): Promise<string> {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  const absPath = path.isAbsolute(input.file_path)
    ? input.file_path
    : path.join(cwd, input.file_path);

  const uri = vscode.Uri.file(absPath);
  const doc = await vscode.workspace.openTextDocument(uri);
  const lines = doc.getText().split('\n');
  return lines.map((line, i) => `${i + 1}\t${line}`).join('\n');
}
