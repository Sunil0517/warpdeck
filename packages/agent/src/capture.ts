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

// Track actual captured screen resolution so normalized 0..1 mouse coordinates map pixel-accurately.
let lastScreenSize = { width: 1920, height: 1080 };

export function parseJpegSize(buf: Buffer): { width: number; height: number } | null {
  let i = 2;
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  while (i < buf.length - 8) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    if (marker === 0xd8 || marker === 0xd9) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

// Linux evdev keycodes for `ydotool key` (supports shortcuts like Alt+Tab, Super, Ctrl+S, VS Code palette!)
const EVDEV_KEYS: Record<string, number> = {
  escape: 1,
  '1': 2, '2': 3, '3': 4, '4': 5, '5': 6, '6': 7, '7': 8, '8': 9, '9': 10, '0': 11,
  '-': 12, '=': 13, backspace: 14, tab: 15,
  q: 16, w: 17, e: 18, r: 19, t: 20, y: 21, u: 22, i: 23, o: 24, p: 25,
  '[': 26, ']': 27, enter: 28, return: 28, control: 29,
  a: 30, s: 31, d: 32, f: 33, g: 34, h: 35, j: 36, k: 37, l: 38,
  ';': 39, "'": 40, '`': 41, shift: 42, '\\': 43,
  z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50,
  ',': 51, '.': 52, '/': 53,
  alt: 56, ' ': 57, space: 57, capslock: 58,
  f1: 59, f2: 60, f3: 61, f4: 62, f5: 63, f6: 64, f7: 65, f8: 66, f9: 67, f10: 68, f11: 87, f12: 88,
  home: 102, arrowup: 103, up: 103, pageup: 104, arrowleft: 105, left: 105,
  arrowright: 106, right: 106, end: 107, arrowdown: 108, down: 108, pagedown: 109,
  insert: 110, delete: 111, meta: 125, super: 125,
};

const EVDEV_CTRL = 29;
const EVDEV_SHIFT = 42;
const EVDEV_ALT = 56;
const EVDEV_META = 125;

function ydotoolEnv(): NodeJS.ProcessEnv {
  if (process.env.YDOTOOL_SOCKET) return process.env;
  for (const sock of ['/tmp/.ydotool_socket', `/run/user/${process.getuid?.() ?? 1000}/.ydotool_socket`]) {
    if (fs.existsSync(sock)) {
      return { ...process.env, YDOTOOL_SOCKET: sock };
    }
  }
  return process.env;
}

function buildYdotoolKeySeq(event: Extract<InputEvent, { kind: 'key' }>): string[] | null {
  const normalized = event.key.toLowerCase();
  const code = EVDEV_KEYS[normalized];
  if (code === undefined) return null;

  const mods: number[] = [];
  if (event.ctrl && normalized !== 'control') mods.push(EVDEV_CTRL);
  if (event.alt && normalized !== 'alt') mods.push(EVDEV_ALT);
  if (event.shift && normalized !== 'shift') mods.push(EVDEV_SHIFT);
  if (event.meta && normalized !== 'meta' && normalized !== 'super') mods.push(EVDEV_META);

  // Press modifiers -> press & release main key -> release modifiers in reverse
  const seq: string[] = [];
  for (const m of mods) seq.push(`${m}:1`);
  seq.push(`${code}:1`, `${code}:0`);
  for (let i = mods.length - 1; i >= 0; i -= 1) seq.push(`${mods[i]}:0`);
  return seq;
}

function clampCoord(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

function toPixels(nx: number, ny: number): { px: number; py: number } {
  return {
    px: Math.round(clampCoord(nx) * lastScreenSize.width),
    py: Math.round(clampCoord(ny) * lastScreenSize.height),
  };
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
    let data: Buffer;
    let source = 'unknown';

    if (process.platform === 'darwin') {
      await execFileAsync('screencapture', ['-x', '-t', 'jpg', tmpFile]);
      data = fs.readFileSync(tmpFile);
      source = 'macos-screencapture';
    } else if (process.platform === 'linux' && diag.displayServer === 'wayland') {
      if (diag.compositor.includes('Hyprland') || diag.compositor.includes('Sway')) {
        await execFileAsync('grim', ['-t', 'jpeg', '-q', String(preset.jpegQuality), tmpFile]);
        data = fs.readFileSync(tmpFile);
        source = 'wayland-grim';
      } else if (diag.compositor.includes('KDE')) {
        await execFileAsync('spectacle', ['-b', '-n', '-f', '-o', tmpFile]);
        data = fs.readFileSync(tmpFile);
        source = 'garuda-wayland-spectacle';
      } else {
        throw new Error(
          'Headless Wayland capture needs grim (wlroots), spectacle (KDE), or the WarpDeck desktop app (PipeWire portal with saved restore token).'
        );
      }
    } else if (process.platform === 'linux' && diag.displayServer === 'x11') {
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
      data = fs.readFileSync(tmpFile);
      source = 'linux-x11grab';
    } else if (process.platform === 'win32') {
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
      data = fs.readFileSync(tmpFile);
      source = 'windows-gdigrab';
    } else {
      throw new Error(`No capture backend available for ${diag.os}/${diag.displayServer}`);
    }

    const parsed = parseJpegSize(data);
    if (parsed) lastScreenSize = parsed;

    return {
      dataBase64: data.toString('base64'),
      mime: 'image/jpeg',
      width: parsed?.width ?? preset.maxWidth,
      height: parsed?.height ?? Math.round((preset.maxWidth * 9) / 16),
      source,
    };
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
      const { px, py } = toPixels(event.x, event.y);
      if (event.action === 'move') {
        await execFileAsync('xdotool', ['mousemove', String(px), String(py)]);
      } else if (event.action === 'down') {
        const btn = event.button === 'right' ? '3' : event.button === 'middle' ? '2' : '1';
        await execFileAsync('xdotool', ['mousemove', String(px), String(py), 'mousedown', btn]);
      } else if (event.action === 'up') {
        const btn = event.button === 'right' ? '3' : event.button === 'middle' ? '2' : '1';
        await execFileAsync('xdotool', ['mouseup', btn]);
      } else if (event.action === 'dblclick') {
        await execFileAsync('xdotool', ['mousemove', String(px), String(py), 'click', '--repeat', '2', '1']);
      } else if (event.action === 'wheel') {
        const btn = (event.deltaY ?? 0) > 0 ? '5' : '4';
        await execFileAsync('xdotool', ['mousemove', String(px), String(py), 'click', btn]);
      }
      return;
    }

    const keyMap: Record<string, string> = {
      enter: 'Return',
      escape: 'Escape',
      backspace: 'BackSpace',
      delete: 'Delete',
      tab: 'Tab',
      ' ': 'space',
      arrowup: 'Up',
      arrowdown: 'Down',
      arrowleft: 'Left',
      arrowright: 'Right',
      meta: 'Super_L',
      super: 'Super_L',
    };
    const keyLower = event.key.toLowerCase();
    const mappedKey = keyMap[keyLower] ?? (event.key.length === 1 ? event.key : event.key);
    const combo = [
      event.ctrl ? 'ctrl' : '',
      event.alt ? 'alt' : '',
      event.shift ? 'shift' : '',
      event.meta ? 'super' : '',
      mappedKey,
    ]
      .filter(Boolean)
      .join('+');
    await execFileAsync('xdotool', ['key', combo]);
    return;
  }

  if (process.platform === 'linux' && diag.displayServer === 'wayland') {
    const env = ydotoolEnv();
    if (event.kind === 'mouse') {
      const { px, py } = toPixels(event.x, event.y);
      if (event.action === 'move') {
        await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(px), '-y', String(py)], { env });
      } else if (event.action === 'down') {
        await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(px), '-y', String(py)], { env });
        const btnDown = event.button === 'right' ? '0x41' : event.button === 'middle' ? '0x42' : '0x40';
        await execFileAsync('ydotool', ['click', btnDown], { env });
      } else if (event.action === 'up') {
        const btnUp = event.button === 'right' ? '0x81' : event.button === 'middle' ? '0x82' : '0x80';
        await execFileAsync('ydotool', ['click', btnUp], { env });
      } else if (event.action === 'dblclick') {
        await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(px), '-y', String(py)], { env });
        await execFileAsync('ydotool', ['click', '0xC0', '--repeat', '2', '--next-delay', '60'], { env });
      } else if (event.action === 'wheel') {
        const dy = (event.deltaY ?? 0) > 0 ? -3 : 3;
        await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(px), '-y', String(py)], { env });
        await execFileAsync('ydotool', ['mousemove', '--wheel', '-y', String(dy)], { env });
      }
      return;
    }

    // Keyboard: use evdev keycodes whenever modifiers or special keys are involved (Alt+Tab, Super, Enter, Ctrl+Shift+P, etc.)
    const hasMod = Boolean(event.ctrl || event.alt || event.meta);
    if (hasMod || event.key.length > 1) {
      const seq = buildYdotoolKeySeq(event);
      if (seq) {
        await execFileAsync('ydotool', ['key', ...seq], { env });
        return;
      }
    }
    if (event.key.length === 1) {
      await execFileAsync('ydotool', ['type', '--key-delay', '0', event.key], { env });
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
