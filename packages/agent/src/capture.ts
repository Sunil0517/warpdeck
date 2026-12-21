import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { QUALITY_PRESETS, type HostDiagnostics, type InputEvent, type QualityPresetId } from '@warpdeck/shared';

const execFileAsync = promisify(execFile);

export interface CapturedFrame {
  dataBase64: string;
  mime: string;
  width: number;
  height: number;
  source: string;
}

/**
 * Cross-platform screen capture adapter.
 * Primary high-FPS path uses WebRTC desktopCapturer in the Electron shell;
 * this adapter powers the headless daemon & Garuda Wayland/X11 relay fallback.
 */
export async function captureSingleFrame(
  diag: HostDiagnostics,
  presetId: QualityPresetId
): Promise<CapturedFrame> {
  const preset = QUALITY_PRESETS[presetId];
  const tmpFile = path.join(os.tmpdir(), `warpdeck-frame-${process.pid}.jpg`);

  try {
    if (process.platform === 'darwin') {
      await execFileAsync('screencapture', ['-x', '-t', 'jpg', tmpFile]);
      const data = fs.readFileSync(tmpFile);
      return {
        dataBase64: data.toString('base64'),
        mime: 'image/jpeg',
        width: preset.maxWidth,
        height: Math.round((preset.maxWidth * 9) / 16),
        source: 'macos-screencapture',
      };
    }

    if (process.platform === 'linux' && diag.displayServer === 'wayland') {
      if (diag.compositor.includes('Hyprland') || diag.compositor.includes('Sway')) {
        await execFileAsync('grim', ['-t', 'jpeg', '-q', String(preset.jpegQuality), tmpFile]);
        const data = fs.readFileSync(tmpFile);
        return {
          dataBase64: data.toString('base64'),
          mime: 'image/jpeg',
          width: preset.maxWidth,
          height: Math.round((preset.maxWidth * 9) / 16),
          source: 'wayland-grim',
        };
      }
      if (diag.compositor.includes('KDE')) {
        await execFileAsync('spectacle', ['-b', '-n', '-f', '-o', tmpFile]);
        const data = fs.readFileSync(tmpFile);
        return {
          dataBase64: data.toString('base64'),
          mime: 'image/jpeg',
          width: preset.maxWidth,
          height: Math.round((preset.maxWidth * 9) / 16),
          source: 'garuda-wayland-spectacle',
        };
      }
      throw new Error(
        'Headless Wayland capture needs grim (wlroots), spectacle (KDE), or the WarpDeck desktop app (PipeWire portal with saved restore token).'
      );
    }

    if (process.platform === 'linux' && diag.displayServer === 'x11') {
      const display = process.env.DISPLAY || ':0';
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'x11grab',
        '-i',
        display,
        '-frames:v',
        '1',
        '-q:v',
        String(Math.max(2, Math.round((100 - preset.jpegQuality) / 3))),
        tmpFile,
      ]);
      const data = fs.readFileSync(tmpFile);
      return {
        dataBase64: data.toString('base64'),
        mime: 'image/jpeg',
        width: preset.maxWidth,
        height: Math.round((preset.maxWidth * 9) / 16),
        source: 'linux-x11grab',
      };
    }

    if (process.platform === 'win32') {
      await execFileAsync('ffmpeg', [
        '-y',
        '-f',
        'gdigrab',
        '-i',
        'desktop',
        '-frames:v',
        '1',
        '-q:v',
        '5',
        tmpFile,
      ]);
      const data = fs.readFileSync(tmpFile);
      return {
        dataBase64: data.toString('base64'),
        mime: 'image/jpeg',
        width: preset.maxWidth,
        height: Math.round((preset.maxWidth * 9) / 16),
        source: 'windows-gdigrab',
      };
    }

    throw new Error(`No capture backend available for ${diag.os}/${diag.displayServer}`);
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
}

export async function injectInputEvent(diag: HostDiagnostics, event: InputEvent): Promise<void> {
  if (process.platform === 'linux' && diag.displayServer === 'x11') {
    if (event.kind === 'mouse') {
      if (event.action === 'down' || event.action === 'up') {
        const btn = event.button === 'right' ? '3' : event.button === 'middle' ? '2' : '1';
        await execFileAsync('xdotool', [event.action === 'down' ? 'mousedown' : 'mouseup', btn]);
      } else if (event.action === 'wheel') {
        const btn = (event.deltaY ?? 0) > 0 ? '5' : '4';
        await execFileAsync('xdotool', ['click', btn]);
      }
      return;
    }
    const combo = [
      event.ctrl ? 'ctrl' : '',
      event.alt ? 'alt' : '',
      event.shift ? 'shift' : '',
      event.meta ? 'super' : '',
      event.key.length === 1 ? event.key : event.key.toLowerCase(),
    ]
      .filter(Boolean)
      .join('+');
    await execFileAsync('xdotool', ['key', combo]);
    return;
  }

  if (process.platform === 'linux' && diag.displayServer === 'wayland') {
    if (event.kind === 'mouse') {
      if (event.action === 'down' || event.action === 'up') {
        const btn = event.button === 'right' ? '0xC1' : event.button === 'middle' ? '0xC2' : '0xC0';
        await execFileAsync('ydotool', ['click', btn]);
      }
      return;
    }
    if (event.key.length === 1) {
      await execFileAsync('ydotool', ['type', event.key]);
    }
    return;
  }

  if (process.platform === 'darwin' && event.kind === 'key' && event.key.length === 1 && !event.ctrl && !event.meta) {
    await execFileAsync('osascript', [
      '-e',
      `tell application "System Events" to keystroke "${event.key.replace(/"/g, '\\"')}"`,
    ]);
  }
}
