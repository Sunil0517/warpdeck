import type { InputKeyEvent, OperatingSystem } from './protocol.js';

export interface KeyMapOptions {
  sourceOs: OperatingSystem;
  targetOs: OperatingSystem;
  remapMacCmdToCtrl: boolean;
  terminalMode?: boolean;
}

const TERMINAL_SHIFT_KEYS = new Set(['c', 'v', 'x', 'a', 'f']);

/**
 * Translates keyboard shortcuts cleanly when driving Garuda Linux or Windows
 * from a MacBook (e.g., Cmd+C -> Ctrl+C in GUI apps, or Ctrl+Shift+C in terminals).
 */
export function mapKeyEvent(event: InputKeyEvent, options: KeyMapOptions): InputKeyEvent {
  if (!options.remapMacCmdToCtrl) {
    return { ...event };
  }

  const macToNonMac = options.sourceOs === 'macos' && options.targetOs !== 'macos';
  if (!macToNonMac || !event.meta) {
    return { ...event };
  }

  const normalizedKey = event.key.toLowerCase();
  const mapped: InputKeyEvent = {
    ...event,
    meta: false,
    ctrl: true,
    mappedFromMacCmd: true,
  };

  if (options.terminalMode && TERMINAL_SHIFT_KEYS.has(normalizedKey)) {
    mapped.shift = true;
  }

  return mapped;
}

export function formatShortcutHint(key: string, targetOs: OperatingSystem): string {
  const upper = key.toUpperCase();
  return targetOs === 'macos' ? `⌘+${upper}` : `Ctrl+${upper}`;
}
