import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  generateDeviceId,
  generateIdentityKeyPair,
  generatePairingCode,
  hashSecret,
  type IdentityKeyPair,
} from '@warpdeck/shared';

export interface AgentConfig {
  deviceId: string;
  deviceName: string;
  relayUrl: string;
  pairingCode: string;
  unattendedEnabled: boolean;
  unattendedHash?: string;
  identity: IdentityKeyPair;
  waylandRestoreToken?: string;
  resumeToken?: string;
  defaultQualityPreset: 'crisp-text' | 'balanced' | 'low-bandwidth';
}

export function getConfigDir(): string {
  if (process.env.WARPDECK_CONFIG_DIR) {
    return process.env.WARPDECK_CONFIG_DIR;
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'WarpDeck');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'WarpDeck');
  }
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'warpdeck');
}

export function getConfigPath(configDir = getConfigDir()): string {
  return path.join(configDir, 'agent.json');
}

export function loadOrCreateConfig(overrides: {
  configDir?: string;
  relayUrl?: string;
  deviceName?: string;
  unattendedPassphrase?: string;
  rotatePairingCode?: boolean;
} = {}): AgentConfig {
  const dir = overrides.configDir ?? getConfigDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = getConfigPath(dir);

  let config: AgentConfig;
  if (fs.existsSync(filePath)) {
    config = JSON.parse(fs.readFileSync(filePath, 'utf8')) as AgentConfig;
  } else {
    config = {
      deviceId: generateDeviceId(),
      deviceName: os.hostname(),
      relayUrl: 'ws://127.0.0.1:8787/ws',
      pairingCode: generatePairingCode(6),
      unattendedEnabled: false,
      identity: generateIdentityKeyPair(),
      defaultQualityPreset: 'crisp-text',
    };
  }

  if (overrides.relayUrl) config.relayUrl = overrides.relayUrl;
  if (overrides.deviceName) config.deviceName = overrides.deviceName;
  if (overrides.rotatePairingCode) config.pairingCode = generatePairingCode(6);
  if (overrides.unattendedPassphrase) {
    config.unattendedEnabled = true;
    config.unattendedHash = hashSecret(overrides.unattendedPassphrase);
  }

  saveConfig(config, dir);
  return config;
}

export function saveConfig(config: AgentConfig, configDir = getConfigDir()): void {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const filePath = getConfigPath(configDir);
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2), { mode: 0o600 });
}

export function saveWaylandRestoreToken(token: string, configDir = getConfigDir()): void {
  const tokenPath = path.join(configDir, 'wayland-restore-token');
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(tokenPath, token.trim(), { mode: 0o600 });
}

export function hasWaylandRestoreToken(configDir = getConfigDir()): boolean {
  const tokenPath = path.join(configDir, 'wayland-restore-token');
  return fs.existsSync(tokenPath) && fs.readFileSync(tokenPath, 'utf8').trim().length > 0;
}
