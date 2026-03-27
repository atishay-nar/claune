import * as vscode from 'vscode';

export async function globTool(input: {
  pattern: string;
  path?: string;
}): Promise<string> {
  const pattern = input.path ? `${input.path}/${input.pattern}` : input.pattern;
  const files = await vscode.workspace.findFiles(pattern, '**/node_modules/**', 500);

  if (files.length === 0) {
    return 'No files found matching the pattern.';
  }

  return files
    .map(f => vscode.workspace.asRelativePath(f))
    .sort()
    .join('\n');
}
