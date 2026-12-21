export type OperatingSystem = 'macos' | 'windows' | 'linux' | 'garuda';
export type DisplayServer = 'wayland' | 'x11' | 'quartz' | 'win32' | 'headless' | 'unknown';
export type QualityPresetId = 'crisp-text' | 'balanced' | 'low-bandwidth';

export interface DeviceSummary {
  deviceId: string;
  name: string;
  os: OperatingSystem;
  distro: string;
  displayServer: DisplayServer;
  compositor: string;
  arch: string;
  online: boolean;
  unattendedEnabled: boolean;
  capabilities: {
    screen: boolean;
    input: boolean;
    shell: boolean;
    files: boolean;
    clipboard: boolean;
    portForward: boolean;
    ssh: boolean;
  };
  lastSeen: string;
  version: string;
}

export interface CapabilityCheck {
  name: string;
  available: boolean;
  path?: string;
  detail: string;
  installHint?: string;
}

export interface HostDiagnostics {
  os: OperatingSystem;
  distro: string;
  isGaruda: boolean;
  arch: string;
  kernel: string;
  displayServer: DisplayServer;
  compositor: string;
  hostname: string;
  username: string;
  waylandRestoreTokenSaved: boolean;
  hardwareEncoder: string;
  sshServerActive: boolean;
  capabilities: CapabilityCheck[];
  recommendedCommands: string[];
  collectedAt: string;
}

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
  permissions?: string;
}

export interface FrameData {
  dataUrl: string;
  width: number;
  height: number;
  seq: number;
  ts: number;
  source: string;
}
