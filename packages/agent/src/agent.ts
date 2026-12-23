import WebSocket from 'ws';
import {
  QUALITY_PRESETS,
  ReconnectController,
  decryptJson,
  deriveSessionKey,
  encryptJson,
  generateEphemeralKeyPair,
  generateToken,
  type HostDiagnostics,
  type QualityPresetId,
  type RelayServerMessage,
  type SessionMessage,
} from '@warpdeck/shared';
import { captureSingleFrame, injectInputEvent } from './capture.js';
import { readClipboard, writeClipboard } from './clipboard.js';
import { saveConfig, type AgentConfig } from './config.js';
import { listDirectory, readFileSafe, writeFileSafe } from './files.js';
import { detectHostDiagnostics } from './platform.js';
import { ShellManager } from './shell.js';
import { TunnelManager } from './tunnel.js';

export interface AgentOptions {
  config: AgentConfig;
  configDir?: string;
  onLog?: (msg: string) => void;
  onStatus?: (state: string) => void;
  autoCaptureEnabled?: boolean;
}

interface ActiveHostSession {
  sessionId: string;
  controllerDeviceId: string;
  controllerName: string;
  sessionKey: Buffer;
  screenTimer: ReturnType<typeof setInterval> | null;
  frameSeq: number;
  capturing: boolean;
  lastInputError?: string;
  inputChain: Promise<void>;
}

export class WarpDeckAgent {
  private readonly config: AgentConfig;
  private readonly configDir?: string;
  private readonly log: (msg: string) => void;
  private readonly onStatus: (state: string) => void;
  private readonly diagnostics: HostDiagnostics;
  private readonly reconnect = new ReconnectController({ initialDelayMs: 400, maxDelayMs: 12_000 });
  private readonly shells = new ShellManager();
  private readonly tunnels = new TunnelManager();
  private readonly sessions = new Map<string, ActiveHostSession>();
  private readonly autoCaptureEnabled: boolean;

  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(options: AgentOptions) {
    this.config = options.config;
    this.configDir = options.configDir;
    this.log = options.onLog ?? ((msg) => console.log(`[agent] ${msg}`));
    this.onStatus = options.onStatus ?? (() => {});
    this.autoCaptureEnabled = options.autoCaptureEnabled ?? true;
    this.diagnostics = detectHostDiagnostics({ configDir: this.configDir });
  }

  getDiagnostics(): HostDiagnostics {
    return this.diagnostics;
  }

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.reconnect.stop();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const sess of this.sessions.values()) {
      if (sess.screenTimer) clearInterval(sess.screenTimer);
    }
    this.sessions.clear();
    this.shells.closeAll();
    this.tunnels.closeAll();
    if (this.ws) {
      try {
        this.ws.close(1000, 'Agent shutdown');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.onStatus('stopped');
  }

  private connect(): void {
    if (this.stopped) return;
    this.reconnect.markConnecting();
    this.onStatus('connecting');
    this.log(`Dialing relay ${this.config.relayUrl}...`);

    const ws = new WebSocket(this.config.relayUrl);
    this.ws = ws;

    ws.on('open', () => {
      this.reconnect.markConnected();
      this.onStatus('connected');
      this.log(`Connected as ${this.config.deviceId} (${this.diagnostics.distro} / ${this.diagnostics.displayServer})`);

      ws.send(
        JSON.stringify({
          type: 'register',
          role: 'host',
          deviceId: this.config.deviceId,
          name: this.config.deviceName,
          publicKey: this.config.identity.publicKeyPem,
          pairingCode: this.config.pairingCode,
          unattendedEnabled: this.config.unattendedEnabled,
          unattendedHash: this.config.unattendedHash,
          resumeToken: this.config.resumeToken,
          metadata: {
            os: this.diagnostics.os,
            distro: this.diagnostics.distro,
            displayServer: this.diagnostics.displayServer,
            compositor: this.diagnostics.compositor,
            arch: this.diagnostics.arch,
            unattendedEnabled: this.config.unattendedEnabled,
            capabilities: {
              screen: true,
              input: true,
              shell: true,
              files: true,
              clipboard: true,
              portForward: true,
              ssh: this.diagnostics.sshServerActive,
            },
            version: '0.1.0',
          },
        })
      );

      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 15_000);
    });

    ws.on('message', (raw) => {
      let msg: RelayServerMessage;
      try {
        msg = JSON.parse(raw.toString('utf8')) as RelayServerMessage;
      } catch {
        return;
      }
      void this.handleRelayMessage(msg);
    });

    ws.on('close', (code) => {
      if (this.heartbeatTimer) {
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (this.stopped) return;
      this.onStatus('reconnecting');
      const delay = this.reconnect.scheduleRetry(() => this.connect(), `close:${code}`);
      if (delay !== null) {
        this.log(`Connection dropped (${code}). Auto-reconnecting in ${delay}ms...`);
      }
    });

    ws.on('error', (err) => {
      this.log(`Socket error: ${err.message}`);
    });
  }

  private sendEncrypted(
    session: ActiveHostSession,
    channel: 'control' | 'frame' | 'shell' | 'file' | 'tunnel' | 'clipboard',
    payload: SessionMessage
  ): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        type: 'relay-data',
        sessionId: session.sessionId,
        channel,
        encrypted: encryptJson(session.sessionKey, payload),
      })
    );
  }

  private async handleRelayMessage(msg: RelayServerMessage): Promise<void> {
    if (msg.type === 'registered') {
      this.config.resumeToken = msg.resumeToken;
      if (this.configDir) saveConfig(this.config, this.configDir);
      return;
    }

    if (msg.type === 'incoming-session') {
      const eph = generateEphemeralKeyPair();
      const sessionKey = deriveSessionKey(eph.privateKeyPem, msg.ephemeralPubKey, msg.sessionId);
      const existing = this.sessions.get(msg.sessionId);
      if (existing?.screenTimer) clearInterval(existing.screenTimer);

      const session: ActiveHostSession = {
        sessionId: msg.sessionId,
        controllerDeviceId: msg.controllerDeviceId,
        controllerName: msg.controllerName,
        sessionKey,
        screenTimer: null,
        frameSeq: 0,
        capturing: false,
        inputChain: Promise.resolve(),
      };
      this.sessions.set(msg.sessionId, session);
      this.log(`Accepted E2EE session ${msg.sessionId} from ${msg.controllerName}${msg.resumed ? ' (resumed)' : ''}`);

      this.ws?.send(
        JSON.stringify({
          type: 'session-accept',
          sessionId: msg.sessionId,
          ephemeralPubKey: eph.publicKeyBase64,
          resumeToken: generateToken(18),
        })
      );

      this.sendEncrypted(session, 'control', {
        type: 'diagnostics-response',
        diagnostics: this.diagnostics,
      });
      return;
    }

    if (msg.type === 'session-closed') {
      const sess = this.sessions.get(msg.sessionId);
      if (sess?.screenTimer) clearInterval(sess.screenTimer);
      this.sessions.delete(msg.sessionId);
      this.log(`Session ${msg.sessionId} closed (${msg.reason ?? 'peer left'})`);
      return;
    }

    if (msg.type === 'relay-data') {
      const session = this.sessions.get(msg.sessionId);
      if (!session || !msg.encrypted) return;
      let payload: SessionMessage;
      try {
        payload = decryptJson<SessionMessage>(session.sessionKey, msg.encrypted);
      } catch (err) {
        this.log(`Rejected undecryptable packet on ${msg.sessionId}: ${(err as Error).message}`);
        return;
      }
      await this.handleSessionMessage(session, payload);
    }
  }

  private async handleSessionMessage(session: ActiveHostSession, msg: SessionMessage): Promise<void> {
    switch (msg.type) {
      case 'diagnostics-request': {
        this.sendEncrypted(session, 'control', {
          type: 'diagnostics-response',
          diagnostics: this.diagnostics,
        });
        break;
      }

      case 'session-heartbeat': {
        this.sendEncrypted(session, 'control', {
          type: 'session-heartbeat-ack',
          seq: msg.seq,
          ts: msg.ts,
        });
        break;
      }

      case 'screen-start': {
        this.startScreenLoop(session, msg.preset);
        break;
      }

      case 'screen-stop': {
        if (session.screenTimer) {
          clearInterval(session.screenTimer);
          session.screenTimer = null;
        }
        this.sendEncrypted(session, 'control', {
          type: 'screen-status',
          active: false,
          source: this.diagnostics.displayServer,
        });
        break;
      }

      case 'input': {
        session.inputChain = session.inputChain.then(async () => {
          try {
            await injectInputEvent(this.diagnostics, msg.event);
            session.lastInputError = undefined;
          } catch (err) {
            const message = (err as Error).message;
            const isMissingYdotool = message.includes('ydotool') && message.includes('ENOENT');
            const isSocketErr = message.includes('socket') || message.includes('connect') || message.includes('Permission denied');
            const friendly = isMissingYdotool
              ? 'Wayland mouse/keyboard needs ydotool. Run on Garuda: sudo pacman -S --needed ydotool && sudo usermod -aG input $USER && systemctl --user enable --now ydotool.service (then log out & back in once).'
              : isSocketErr && this.diagnostics.displayServer === 'wayland'
              ? 'ydotoold user service is not running or lacks /dev/uinput permission. Run on Garuda: systemctl --user enable --now ydotool.service (and check udev rule /etc/udev/rules.d/80-uinput.rules + input group).'
              : `Input error: ${message}`;
            if (session.lastInputError !== friendly) {
              session.lastInputError = friendly;
              this.log(friendly);
              this.sendEncrypted(session, 'control', {
                type: 'screen-status',
                active: Boolean(session.screenTimer),
                source: `${this.diagnostics.os}-${this.diagnostics.displayServer}`,
                error: friendly,
              });
            }
          }
        });
        break;
      }

      case 'shell-open': {
        this.shells.open(
          msg.shellId,
          (data) => this.sendEncrypted(session, 'shell', { type: 'shell-output', shellId: msg.shellId, data }),
          (exitCode) => this.sendEncrypted(session, 'shell', { type: 'shell-close', shellId: msg.shellId, exitCode })
        );
        break;
      }

      case 'shell-input': {
        this.shells.write(msg.shellId, msg.data);
        break;
      }

      case 'shell-close': {
        this.shells.close(msg.shellId);
        break;
      }

      case 'fs-list': {
        try {
          const { resolved, entries } = listDirectory(msg.dirPath);
          this.sendEncrypted(session, 'file', {
            type: 'fs-list-result',
            requestId: msg.requestId,
            dirPath: resolved,
            entries,
          });
        } catch (err) {
          this.sendEncrypted(session, 'file', {
            type: 'fs-list-result',
            requestId: msg.requestId,
            dirPath: msg.dirPath,
            entries: [],
            error: (err as Error).message,
          });
        }
        break;
      }

      case 'fs-read': {
        try {
          const file = readFileSafe(msg.filePath);
          this.sendEncrypted(session, 'file', {
            type: 'fs-read-result',
            requestId: msg.requestId,
            filePath: file.resolved,
            dataBase64: file.dataBase64,
            size: file.size,
            sha256: file.sha256,
          });
        } catch (err) {
          this.sendEncrypted(session, 'file', {
            type: 'fs-read-result',
            requestId: msg.requestId,
            filePath: msg.filePath,
            error: (err as Error).message,
          });
        }
        break;
      }

      case 'fs-write': {
        try {
          const result = writeFileSafe(msg.filePath, msg.dataBase64, msg.sha256);
          this.sendEncrypted(session, 'file', {
            type: 'fs-write-result',
            requestId: msg.requestId,
            filePath: result.resolved,
            bytesWritten: result.bytesWritten,
          });
        } catch (err) {
          this.sendEncrypted(session, 'file', {
            type: 'fs-write-result',
            requestId: msg.requestId,
            filePath: msg.filePath,
            error: (err as Error).message,
          });
        }
        break;
      }

      case 'clipboard-get': {
        try {
          const text = await readClipboard(this.diagnostics.displayServer);
          this.sendEncrypted(session, 'clipboard', {
            type: 'clipboard-result',
            requestId: msg.requestId,
            text,
            ok: true,
          });
        } catch (err) {
          this.sendEncrypted(session, 'clipboard', {
            type: 'clipboard-result',
            requestId: msg.requestId,
            ok: false,
            error: (err as Error).message,
          });
        }
        break;
      }

      case 'clipboard-set': {
        try {
          await writeClipboard(this.diagnostics.displayServer, msg.text);
          this.sendEncrypted(session, 'clipboard', {
            type: 'clipboard-result',
            requestId: msg.requestId,
            ok: true,
          });
        } catch (err) {
          this.sendEncrypted(session, 'clipboard', {
            type: 'clipboard-result',
            requestId: msg.requestId,
            ok: false,
            error: (err as Error).message,
          });
        }
        break;
      }

      case 'tunnel-open': {
        this.tunnels.open(
          msg.tunnelId,
          msg.remoteHost,
          msg.remotePort,
          (ok, error) =>
            this.sendEncrypted(session, 'tunnel', { type: 'tunnel-opened', tunnelId: msg.tunnelId, ok, error }),
          (dataBase64) =>
            this.sendEncrypted(session, 'tunnel', { type: 'tunnel-data', tunnelId: msg.tunnelId, dataBase64 }),
          (reason) =>
            this.sendEncrypted(session, 'tunnel', { type: 'tunnel-close', tunnelId: msg.tunnelId, reason })
        );
        break;
      }

      case 'tunnel-data': {
        this.tunnels.write(msg.tunnelId, msg.dataBase64);
        break;
      }

      case 'tunnel-close': {
        this.tunnels.close(msg.tunnelId);
        break;
      }

      default:
        break;
    }
  }

  private startScreenLoop(session: ActiveHostSession, presetId: QualityPresetId): void {
    if (session.screenTimer) clearInterval(session.screenTimer);
    if (!this.autoCaptureEnabled) {
      this.sendEncrypted(session, 'control', {
        type: 'screen-status',
        active: false,
        source: 'disabled',
        note: 'Screen capture disabled on this host.',
      });
      return;
    }

    const preset = QUALITY_PRESETS[presetId] ?? QUALITY_PRESETS['crisp-text'];
    const intervalMs = Math.max(250, Math.round(1000 / Math.min(preset.maxFps, 4)));

    this.sendEncrypted(session, 'control', {
      type: 'screen-status',
      active: true,
      source: `${this.diagnostics.os}-${this.diagnostics.displayServer}`,
      note: `Relay frame stream active (${preset.label}). Use Electron desktop app for WebRTC 60fps P2P.`,
    });

    session.screenTimer = setInterval(async () => {
      if (session.capturing) return;
      session.capturing = true;
      try {
        const frame = await captureSingleFrame(this.diagnostics, presetId);
        session.frameSeq += 1;
        this.sendEncrypted(session, 'frame', {
          type: 'screen-frame',
          dataBase64: frame.dataBase64,
          mime: frame.mime,
          width: frame.width,
          height: frame.height,
          seq: session.frameSeq,
          ts: Date.now(),
          source: frame.source,
        });
      } catch (err) {
        if (session.screenTimer) {
          clearInterval(session.screenTimer);
          session.screenTimer = null;
        }
        this.sendEncrypted(session, 'control', {
          type: 'screen-status',
          active: false,
          source: `${this.diagnostics.os}-${this.diagnostics.displayServer}`,
          error: (err as Error).message,
        });
      } finally {
        session.capturing = false;
      }
    }, intervalMs);
  }
}
