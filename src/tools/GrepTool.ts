import * as vscode from 'vscode';
import { exec } from 'child_process';
import * as path from 'path';

export async function grepTool(input: {
  pattern: string;
  path?: string;
  glob?: string;
}): Promise<string> {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const searchDir = input.path ? path.join(cwd, input.path) : cwd;
  const globFlag = input.glob ? `--include="${input.glob}"` : '';

  // Use ripgrep if available, otherwise fall back to grep
  const cmd = `rg --no-heading -n ${globFlag} --glob "!node_modules" -e ${JSON.stringify(input.pattern)} ${JSON.stringify(searchDir)} 2>/dev/null || grep -rn ${globFlag} --exclude-dir=node_modules -E ${JSON.stringify(input.pattern)} ${JSON.stringify(searchDir)} 2>/dev/null`;

  return new Promise((resolve) => {
    exec(cmd, { cwd, maxBuffer: 5 * 1024 * 1024, timeout: 15000 }, (error, stdout) => {
      if (!stdout.trim()) {
        resolve('No matches found.');
        return;
      }
      // Make paths relative
      const lines = stdout.trim().split('\n').slice(0, 300).map(line => {
        return line.replace(cwd + '/', '').replace(cwd + path.sep, '');
      });
      resolve(lines.join('\n'));
    });
  });
}
