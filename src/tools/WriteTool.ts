import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export async function writeTool(input: {
  file_path: string;
  content: string;
}): Promise<string> {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  const absPath = path.isAbsolute(input.file_path)
    ? input.file_path
    : path.join(cwd, input.file_path);

  const uri = vscode.Uri.file(absPath);
  const edit = new vscode.WorkspaceEdit();
  const exists = fs.existsSync(absPath);

  if (exists) {
    const doc = await vscode.workspace.openTextDocument(uri);
    const fullRange = new vscode.Range(
      doc.positionAt(0),
      doc.positionAt(doc.getText().length)
    );
    edit.replace(uri, fullRange, input.content);
  } else {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    edit.createFile(uri, { overwrite: true });
    edit.insert(uri, new vscode.Position(0, 0), input.content);
  }

  await vscode.workspace.applyEdit(edit);
  const lineCount = input.content.split('\n').length;
  return `Wrote ${lineCount} lines to ${input.file_path}`;
}
