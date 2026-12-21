import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

function pickShell(): { cmd: string; args: string[] } {
  if (process.platform === 'win32') {
    return { cmd: 'powershell.exe', args: ['-NoLogo'] };
  }
  const candidates = [process.env.SHELL, '/usr/bin/fish', '/bin/zsh', '/bin/bash', '/bin/sh'].filter(Boolean) as string[];
  for (const shell of candidates) {
    if (fs.existsSync(shell)) {
      return { cmd: shell, args: shell.endsWith('fish') ? ['-i'] : ['-i'] };
    }
  }
  return { cmd: '/bin/sh', args: [] };
}

export class ShellManager {
  private readonly shells = new Map<string, ChildProcessWithoutNullStreams>();

  open(
    shellId: string,
    onOutput: (data: string) => void,
    onClose: (exitCode: number | null) => void
  ): void {
    if (this.shells.has(shellId)) {
      onOutput('[WarpDeck] Reattached to existing shell session.\r\n');
      return;
    }
    const { cmd, args } = pickShell();
    const child = spawn(cmd, args, {
      cwd: os.homedir(),
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        WARPDECK_SESSION: '1',
      },
    });
    this.shells.set(shellId, child);
    onOutput(`[WarpDeck] Connected to ${cmd} (${os.hostname()})\n`);

    child.stdout.on('data', (chunk: Buffer) => onOutput(chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => onOutput(chunk.toString('utf8')));
    child.on('close', (code) => {
      this.shells.delete(shellId);
      onClose(code);
    });
    child.on('error', (err) => {
      onOutput(`[WarpDeck] Shell error: ${err.message}\n`);
      this.shells.delete(shellId);
      onClose(1);
    });
  }

  write(shellId: string, data: string): void {
    const child = this.shells.get(shellId);
    if (!child) return;
    child.stdin.write(data);
  }

  close(shellId: string): void {
    const child = this.shells.get(shellId);
    if (!child) return;
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    this.shells.delete(shellId);
  }

  closeAll(): void {
    for (const shellId of Array.from(this.shells.keys())) {
      this.close(shellId);
    }
  }
}
