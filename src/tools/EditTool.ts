import * as vscode from 'vscode';
import * as path from 'path';

export async function editTool(input: {
  file_path: string;
  old_string: string;
  new_string: string;
}): Promise<string> {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  const absPath = path.isAbsolute(input.file_path)
    ? input.file_path
    : path.join(cwd, input.file_path);

  const uri = vscode.Uri.file(absPath);
  // Always read through VS Code API — normalizes line endings so matching works
  const doc = await vscode.workspace.openTextDocument(uri);
  const text = doc.getText();

  const idx = text.indexOf(input.old_string);
  if (idx === -1) {
    // Try to find approximate location to help Claude debug
    const firstLine = input.old_string.split('\n')[0].trim();
    const hasFirstLine = text.includes(firstLine);
    throw new Error(
      `String not found in ${input.file_path}. ` +
      (hasFirstLine
        ? `First line "${firstLine}" was found — check whitespace/indentation.`
        : `"${input.old_string.substring(0, 80)}..." not found.`)
    );
  }

  const startPos = doc.positionAt(idx);
  const endPos = doc.positionAt(idx + input.old_string.length);

  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, new vscode.Range(startPos, endPos), input.new_string);
  await vscode.workspace.applyEdit(edit);

  return `Edited ${input.file_path}`;
}
