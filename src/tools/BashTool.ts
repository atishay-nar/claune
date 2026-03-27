import { exec } from 'child_process';
import * as vscode from 'vscode';

export async function bashTool(input: {
  command: string;
  timeout?: number;
}): Promise<string> {
  const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
  const timeoutMs = Math.min(input.timeout ?? 30000, 120000);

  return new Promise((resolve) => {
    exec(
      input.command,
      { cwd, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error?.killed) {
          resolve(`Command timed out after ${timeoutMs}ms`);
          return;
        }
        const parts: string[] = [];
        if (stdout) parts.push(stdout);
        if (stderr) parts.push(stderr);
        const output = parts.join('\n').trim();
        if (output) {
          resolve(output);
        } else {
          resolve(`(exit code: ${error?.code ?? 0})`);
        }
      }
    );
  });
}
