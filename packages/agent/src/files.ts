import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Hex, type FileEntry } from '@warpdeck/shared';

const MAX_READ_BYTES = 8 * 1024 * 1024; // 8 MiB per single-shot transfer

export function expandUserPath(inputPath: string): string {
  if (!inputPath || inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/')) return path.join(os.homedir(), inputPath.slice(2));
  return path.resolve(inputPath);
}

export function listDirectory(dirPath: string): { resolved: string; entries: FileEntry[] } {
  const resolved = expandUserPath(dirPath);
  const dirents = fs.readdirSync(resolved, { withFileTypes: true });
  const entries: FileEntry[] = [];

  for (const dirent of dirents) {
    const full = path.join(resolved, dirent.name);
    try {
      const stat = fs.statSync(full);
      entries.push({
        name: dirent.name,
        path: full,
        isDirectory: stat.isDirectory(),
        size: stat.isDirectory() ? 0 : stat.size,
        modifiedAt: stat.mtime.toISOString(),
        permissions: (stat.mode & 0o777).toString(8),
      });
    } catch {
      // skip unreadable entry
    }
  }

  entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
  return { resolved, entries };
}

export function readFileSafe(filePath: string): { resolved: string; dataBase64: string; size: number; sha256: string } {
  const resolved = expandUserPath(filePath);
  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) throw new Error('Cannot read a directory');
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(`File exceeds single-shot limit of ${MAX_READ_BYTES / (1024 * 1024)} MiB`);
  }
  const buf = fs.readFileSync(resolved);
  return {
    resolved,
    dataBase64: buf.toString('base64'),
    size: buf.length,
    sha256: sha256Hex(buf),
  };
}

export function writeFileSafe(filePath: string, dataBase64: string, expectedSha256?: string): { resolved: string; bytesWritten: number } {
  const resolved = expandUserPath(filePath);
  const buf = Buffer.from(dataBase64, 'base64');
  if (expectedSha256 && sha256Hex(buf) !== expectedSha256) {
    throw new Error('SHA-256 checksum mismatch on transferred file');
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, buf);
  return { resolved, bytesWritten: buf.length };
}
