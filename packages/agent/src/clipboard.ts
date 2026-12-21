import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DisplayServer } from '@warpdeck/shared';

const execFileAsync = promisify(execFile);

export async function readClipboard(displayServer: DisplayServer): Promise<string> {
  if (process.platform === 'darwin') {
    const { stdout } = await execFileAsync('pbpaste');
    return stdout;
  }
  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', 'Get-Clipboard']);
    return stdout;
  }
  if (displayServer === 'wayland') {
    const { stdout } = await execFileAsync('wl-paste', ['--no-newline']);
    return stdout;
  }
  const { stdout } = await execFileAsync('xclip', ['-selection', 'clipboard', '-o']);
  return stdout;
}

export async function writeClipboard(displayServer: DisplayServer, text: string): Promise<void> {
  if (process.platform === 'darwin') {
    await runWithStdin('pbcopy', [], text);
    return;
  }
  if (process.platform === 'win32') {
    await execFileAsync('powershell', [
      '-NoProfile',
      '-Command',
      `Set-Clipboard -Value @'\n${text.replace(/'/g, "''")}\n'@`,
    ]);
    return;
  }
  if (displayServer === 'wayland') {
    await runWithStdin('wl-copy', [], text);
    return;
  }
  await runWithStdin('xclip', ['-selection', 'clipboard'], text);
}

function runWithStdin(cmd: string, args: string[], input: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, (err) => {
      if (err) reject(err);
      else resolve();
    });
    child.stdin?.write(input);
    child.stdin?.end();
  });
}
