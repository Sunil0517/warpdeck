export type OperatingSystem = 'macos' | 'windows' | 'linux' | 'garuda';
export type DisplayServer = 'wayland' | 'x11' | 'quartz' | 'win32' | 'headless' | 'unknown';
export type ConnectionMode = 'direct-p2p' | 'relay' | 'ssh-tunnel';
export type QualityPresetId = 'crisp-text' | 'balanced' | 'low-bandwidth';

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  description: string;
  maxFps: number;
  maxWidth: number;
  jpegQuality: number; // 1-100 for relay fallback frames
  targetBitrateKbps: number;
  chromaHint: '4:4:4' | '4:2:0';
}

export const QUALITY_PRESETS: Record<QualityPresetId, QualityPreset> = {
  'crisp-text': {
    id: 'crisp-text',
    label: 'Crisp Text (Dev)',
    description: 'Sharp IDE fonts and UI edges, prioritizes clarity over FPS.',
    maxFps: 15,
    maxWidth: 2560,
    jpegQuality: 88,
    targetBitrateKbps: 6000,
    chromaHint: '4:4:4',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    description: 'Smooth scrolling with sharp readable code.',
    maxFps: 30,
    maxWidth: 1920,
    jpegQuality: 72,
    targetBitrateKbps: 3500,
    chromaHint: '4:2:0',
  },
  'low-bandwidth': {
    id: 'low-bandwidth',
    label: 'Low Bandwidth',
    description: 'Resilient on weak Wi-Fi or mobile hotspots.',
    maxFps: 10,
    maxWidth: 1280,
    jpegQuality: 50,
    targetBitrateKbps: 1200,
    chromaHint: '4:2:0',
  },
};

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
  hardwareEncoder: 'vaapi' | 'nvenc' | 'amf' | 'videotoolbox' | 'software' | 'none';
  sshServerActive: boolean;
  capabilities: CapabilityCheck[];
  recommendedCommands: string[];
  collectedAt: string;
}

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
  publicKey: string;
  lastSeen: string;
  rttMs?: number;
  version: string;
}

export interface EncryptedEnvelope {
  iv: string;      // base64 12 bytes
  tag: string;     // base64 16 bytes
  ciphertext: string; // base64
}

export interface InputMouseEvent {
  kind: 'mouse';
  action: 'move' | 'down' | 'up' | 'wheel' | 'dblclick';
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  button?: 'left' | 'right' | 'middle';
  deltaX?: number;
  deltaY?: number;
}

export interface InputKeyEvent {
  kind: 'key';
  action: 'down' | 'up' | 'press';
  key: string;
  code: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
  mappedFromMacCmd?: boolean;
}

export type InputEvent = InputMouseEvent | InputKeyEvent;

export interface FileEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: string;
  permissions?: string;
}

export interface TunnelRule {
  id: string;
  label: string;
  remoteHost: string;
  remotePort: number;
  localPort: number;
  status: 'active' | 'connecting' | 'stopped' | 'error';
  bytesTransferred: number;
  error?: string;
}

export interface SessionTelemetry {
  sessionId: string;
  mode: ConnectionMode;
  rttMs: number;
  fps: number;
  bitrateKbps: number;
  reconnectCount: number;
  droppedFrames: number;
  codec: string;
  connectedSince: string;
}

// Relay control plane messages (client/host <-> relay-server)
export type RelayClientMessage =
  | {
      type: 'register';
      role: 'host' | 'controller';
      deviceId: string;
      name: string;
      publicKey: string;
      pairingCode?: string;
      unattendedEnabled?: boolean;
      unattendedHash?: string;
      metadata: Omit<DeviceSummary, 'deviceId' | 'name' | 'online' | 'publicKey' | 'lastSeen'>;
      resumeToken?: string;
    }
  | {
      type: 'ping';
      ts: number;
    }
  | {
      type: 'list-devices';
    }
  | {
      type: 'session-request';
      targetDeviceId: string;
      pairingCode?: string;
      passphrase?: string;
      ephemeralPubKey: string;
      controllerName: string;
      resumeSessionId?: string;
      resumeToken?: string;
    }
  | {
      type: 'session-accept';
      sessionId: string;
      ephemeralPubKey: string;
      resumeToken: string;
    }
  | {
      type: 'session-reject';
      sessionId: string;
      reason: string;
    }
  | {
      type: 'session-close';
      sessionId: string;
      reason?: string;
    }
  | {
      type: 'signal';
      sessionId: string;
      signalType: 'offer' | 'answer' | 'ice';
      payload: unknown;
    }
  | {
      type: 'relay-data';
      sessionId: string;
      channel: 'control' | 'frame' | 'shell' | 'file' | 'tunnel' | 'clipboard';
      encrypted?: EncryptedEnvelope;
      plain?: SessionMessage;
    }
  | {
      type: 'update-pairing';
      pairingCode: string;
      unattendedEnabled?: boolean;
    };

export type RelayServerMessage =
  | {
      type: 'registered';
      deviceId: string;
      resumeToken: string;
      serverTime: string;
      iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
    }
  | {
      type: 'pong';
      ts: number;
      serverTs: number;
    }
  | {
      type: 'devices';
      devices: DeviceSummary[];
    }
  | {
      type: 'device-status';
      device: DeviceSummary;
    }
  | {
      type: 'incoming-session';
      sessionId: string;
      controllerDeviceId: string;
      controllerName: string;
      controllerPubKey: string;
      ephemeralPubKey: string;
      resumed: boolean;
    }
  | {
      type: 'session-established';
      sessionId: string;
      hostDeviceId: string;
      hostName: string;
      hostEphemeralPubKey: string;
      mode: ConnectionMode;
      resumeToken: string;
    }
  | {
      type: 'session-rejected';
      sessionId?: string;
      targetDeviceId: string;
      reason: string;
    }
  | {
      type: 'session-peer-state';
      sessionId: string;
      peerRole: 'host' | 'controller';
      state: 'connected' | 'reconnecting' | 'disconnected';
    }
  | {
      type: 'session-closed';
      sessionId: string;
      reason?: string;
    }
  | {
      type: 'signal';
      sessionId: string;
      fromDeviceId: string;
      signalType: 'offer' | 'answer' | 'ice';
      payload: unknown;
    }
  | {
      type: 'relay-data';
      sessionId: string;
      fromDeviceId: string;
      channel: 'control' | 'frame' | 'shell' | 'file' | 'tunnel' | 'clipboard';
      encrypted?: EncryptedEnvelope;
      plain?: SessionMessage;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };

// End-to-end session messages (carried over WebRTC DataChannel OR encrypted relay)
export type SessionMessage =
  | { type: 'diagnostics-request' }
  | { type: 'diagnostics-response'; diagnostics: HostDiagnostics }
  | { type: 'screen-start'; preset: QualityPresetId }
  | { type: 'screen-stop' }
  | { type: 'screen-frame'; dataBase64: string; mime: string; width: number; height: number; seq: number; ts: number; source: string }
  | { type: 'screen-status'; active: boolean; source: string; note?: string; error?: string }
  | { type: 'input'; event: InputEvent }
  | { type: 'shell-open'; shellId: string; cols?: number; rows?: number }
  | { type: 'shell-input'; shellId: string; data: string }
  | { type: 'shell-output'; shellId: string; data: string }
  | { type: 'shell-close'; shellId: string; exitCode?: number | null }
  | { type: 'fs-list'; requestId: string; dirPath: string }
  | { type: 'fs-list-result'; requestId: string; dirPath: string; entries: FileEntry[]; error?: string }
  | { type: 'fs-read'; requestId: string; filePath: string }
  | { type: 'fs-read-result'; requestId: string; filePath: string; dataBase64?: string; size?: number; sha256?: string; error?: string }
  | { type: 'fs-write'; requestId: string; filePath: string; dataBase64: string; sha256?: string }
  | { type: 'fs-write-result'; requestId: string; filePath: string; bytesWritten?: number; error?: string }
  | { type: 'clipboard-get'; requestId: string }
  | { type: 'clipboard-set'; requestId: string; text: string }
  | { type: 'clipboard-result'; requestId: string; text?: string; ok: boolean; error?: string }
  | { type: 'tunnel-open'; tunnelId: string; remoteHost: string; remotePort: number }
  | { type: 'tunnel-opened'; tunnelId: string; ok: boolean; error?: string }
  | { type: 'tunnel-data'; tunnelId: string; dataBase64: string }
  | { type: 'tunnel-close'; tunnelId: string; reason?: string }
  | { type: 'wayland-token-status'; saved: boolean; compositor: string; note?: string }
  | { type: 'session-heartbeat'; seq: number; ts: number }
  | { type: 'session-heartbeat-ack'; seq: number; ts: number };
