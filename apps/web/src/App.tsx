import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowUp,
  Check,
  Clipboard,
  Copy,
  Download,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FileText,
  HardDrive,
  Laptop,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Play,
  RefreshCw,
  Server,
  Shield,
  Square,
  Terminal,
  Upload,
  Wifi,
  Zap,
} from 'lucide-react';
import {
  decryptBrowserJson,
  deriveBrowserSessionKey,
  encryptBrowserJson,
  generateBrowserEphemeralKeys,
  generateBrowserIdentityFingerprint,
  type BrowserEphemeralKeys,
  type EncryptedEnvelope,
} from './crypto';
import type {
  DeviceSummary,
  FileEntry,
  FrameData,
  HostDiagnostics,
  QualityPresetId,
} from './types';

type ViewId = 'devices' | 'workspace' | 'diagnostics' | 'host' | 'install';
type WorkspaceTab = 'desktop' | 'terminal' | 'files' | 'tunnels';

function defaultRelayUrl(): string {
  const saved = localStorage.getItem('warpdeck.relayUrl');
  if (saved) return saved;
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${window.location.host}/ws`;
  }
  return 'ws://127.0.0.1:8787/ws';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn"
      style={{ padding: '5px 10px', fontSize: 12 }}
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? 'Copied' : label}
    </button>
  );
}

function getImageNormalizedCoords(
  img: HTMLImageElement,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const rect = img.getBoundingClientRect();
  const natW = img.naturalWidth || rect.width;
  const natH = img.naturalHeight || rect.height;
  const natRatio = natW / natH;
  const boxRatio = rect.width / rect.height;

  let renderW = rect.width;
  let renderH = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (natRatio > boxRatio) {
    renderH = rect.width / natRatio;
    offsetY = (rect.height - renderH) / 2;
  } else {
    renderW = rect.height * natRatio;
    offsetX = (rect.width - renderW) / 2;
  }

  const x = Math.max(0, Math.min(1, (clientX - rect.left - offsetX) / renderW));
  const y = Math.max(0, Math.min(1, (clientY - rect.top - offsetY) / renderH));
  return { x, y };
}

function osLabel(os: string): string {
  if (os === 'garuda') return 'Garuda Linux';
  if (os === 'macos') return 'macOS';
  if (os === 'windows') return 'Windows';
  return 'Linux';
}

export default function App() {
  const [view, setView] = useState<ViewId>('devices');
  const [wsTab, setWsTab] = useState<WorkspaceTab>('desktop');

  // Relay connection state
  const [relayUrl, setRelayUrl] = useState(defaultRelayUrl);
  const [relayState, setRelayState] = useState<'connecting' | 'connected' | 'reconnecting' | 'offline'>('connecting');
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [reconnectCount, setReconnectCount] = useState(0);
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Connect form
  const [targetId, setTargetId] = useState('');
  const [secretInput, setSecretInput] = useState('');
  const [showSecret, setShowSecret] = useState(false);

  // Active session state
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [connectedHost, setConnectedHost] = useState<{ deviceId: string; name: string; os?: string; displayServer?: string } | null>(null);
  const [peerState, setPeerState] = useState<'connected' | 'reconnecting'>('connected');
  const [diagnostics, setDiagnostics] = useState<HostDiagnostics | null>(null);

  // Screen & controls
  const [preset, setPreset] = useState<QualityPresetId>('crisp-text');
  const [remapCmdToCtrl, setRemapCmdToCtrl] = useState(true);
  const [screenActive, setScreenActive] = useState(false);
  const [screenStatusNote, setScreenStatusNote] = useState<string | null>(null);
  const [frame, setFrame] = useState<FrameData | null>(null);
  const [fps, setFps] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const frameTimesRef = useRef<number[]>([]);
  const viewportRef = useRef<HTMLDivElement>(null);
  const lastMouseMoveSentRef = useRef(0);

  // Terminal
  const [shellId] = useState('dev-shell-1');
  const [termOutput, setTermOutput] = useState('');
  const [termInput, setTermInput] = useState('');
  const termEndRef = useRef<HTMLDivElement>(null);

  // Files
  const [cwd, setCwd] = useState('~');
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [fsError, setFsError] = useState<string | null>(null);

  // Clipboard & tunnels
  const [clipNote, setClipNote] = useState<string | null>(null);
  const [tunnelPort, setTunnelPort] = useState('22');
  const [tunnelLog, setTunnelLog] = useState<string[]>([]);

  // Refs for persistent socket & E2EE key
  const wsRef = useRef<WebSocket | null>(null);
  const sessionKeyRef = useRef<CryptoKey | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const pendingEphRef = useRef<BrowserEphemeralKeys | null>(null);
  const resumeTokenRef = useRef<string | null>(null);
  const sessionResumeRef = useRef<{ sessionId: string; token: string } | null>(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const hasConnectedOnceRef = useRef(false);

  const sendEncrypted = useCallback(
    async (
      channel: 'control' | 'frame' | 'shell' | 'file' | 'tunnel' | 'clipboard',
      payload: unknown
    ) => {
      const ws = wsRef.current;
      const key = sessionKeyRef.current;
      const sid = sessionIdRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN || !key || !sid) return;
      const encrypted = await encryptBrowserJson(key, payload);
      ws.send(JSON.stringify({ type: 'relay-data', sessionId: sid, channel, encrypted }));
    },
    []
  );

  const handleSessionPayload = useCallback((msg: Record<string, unknown>) => {
    const type = msg.type as string;
    if (type === 'diagnostics-response') {
      setDiagnostics(msg.diagnostics as HostDiagnostics);
      return;
    }
    if (type === 'screen-status') {
      setScreenActive(Boolean(msg.active));
      setScreenStatusNote((msg.error as string) || (msg.note as string) || null);
      return;
    }
    if (type === 'screen-frame') {
      const now = Date.now();
      frameTimesRef.current = [...frameTimesRef.current.filter((t) => now - t < 2000), now];
      setFps(Math.round((frameTimesRef.current.length / 2) * 10) / 10);
      setFrame({
        dataUrl: `data:${msg.mime};base64,${msg.dataBase64}`,
        width: msg.width as number,
        height: msg.height as number,
        seq: msg.seq as number,
        ts: msg.ts as number,
        source: msg.source as string,
      });
      return;
    }
    if (type === 'shell-output') {
      setTermOutput((prev) => (prev + String(msg.data)).slice(-24000));
      return;
    }
    if (type === 'shell-close') {
      setTermOutput((prev) => `${prev}\n[Shell exited with code ${msg.exitCode ?? '?'}]\n`);
      return;
    }
    if (type === 'fs-list-result') {
      setCwd(String(msg.dirPath || '~'));
      setFiles((msg.entries as FileEntry[]) || []);
      setFsError((msg.error as string) || null);
      return;
    }
    if (type === 'fs-read-result') {
      if (msg.error) {
        setFsError(String(msg.error));
        return;
      }
      const bin = atob(String(msg.dataBase64 || ''));
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
      const blob = new Blob([arr]);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = String(msg.filePath).split(/[\\/]/).pop() || 'download';
      a.click();
      URL.revokeObjectURL(url);
      return;
    }
    if (type === 'fs-write-result') {
      if (msg.error) setFsError(String(msg.error));
      else void sendEncrypted('file', { type: 'fs-list', requestId: `r-${Date.now()}`, dirPath: cwd });
      return;
    }
    if (type === 'clipboard-result') {
      if (msg.ok && typeof msg.text === 'string') {
        void navigator.clipboard.writeText(msg.text);
        setClipNote(`Pulled ${msg.text.length} chars from remote clipboard.`);
      } else if (msg.ok) {
        setClipNote('Pushed text to remote clipboard.');
      } else {
        setClipNote(`Clipboard hint: ${msg.error}`);
      }
      setTimeout(() => setClipNote(null), 3500);
      return;
    }
    if (type === 'tunnel-opened') {
      setTunnelLog((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Tunnel ${msg.tunnelId}: ${msg.ok ? 'READY (reachable on host localhost)' : `FAILED — ${msg.error}`}`,
      ]);
      return;
    }
    if (type === 'tunnel-close') {
      setTunnelLog((prev) => [
        ...prev,
        `[${new Date().toLocaleTimeString()}] Tunnel ${msg.tunnelId} closed (${msg.reason || 'done'})`,
      ]);
    }
  }, [cwd, sendEncrypted]);

  const connectRelay = useCallback(async (url: string) => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
    }

    setRelayState(hasConnectedOnceRef.current ? 'reconnecting' : 'connecting');
    const identity = await generateBrowserIdentityFingerprint();
    const ws = new WebSocket(url);
    wsRef.current = ws;

    let pingInterval: number | null = null;

    ws.onopen = () => {
      if (hasConnectedOnceRef.current) {
        setReconnectCount((c) => c + 1);
      }
      hasConnectedOnceRef.current = true;
      reconnectAttemptRef.current = 0;
      setRelayState('connected');
      setErrorMsg(null);

      ws.send(
        JSON.stringify({
          type: 'register',
          role: 'controller',
          deviceId: identity.deviceId,
          name: `Web Deck (${navigator.platform})`,
          publicKey: identity.publicKey,
          resumeToken: resumeTokenRef.current || undefined,
          metadata: {
            os: navigator.userAgent.includes('Mac') ? 'macos' : navigator.userAgent.includes('Win') ? 'windows' : 'linux',
            distro: 'Browser Controller',
            displayServer: 'unknown',
            compositor: 'Web',
            arch: 'web',
            unattendedEnabled: false,
            capabilities: {
              screen: true,
              input: true,
              shell: true,
              files: true,
              clipboard: true,
              portForward: true,
              ssh: false,
            },
            version: '0.1.0',
          },
        })
      );

      pingInterval = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 10_000);
    };

    ws.onmessage = async (ev) => {
      const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      if (msg.type === 'registered') {
        resumeTokenRef.current = String(msg.resumeToken);
        ws.send(JSON.stringify({ type: 'list-devices' }));
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        return;
      }
      if (msg.type === 'pong') {
        setRttMs(Math.max(1, Date.now() - Number(msg.ts)));
        return;
      }
      if (msg.type === 'devices') {
        setDevices((msg.devices as DeviceSummary[]) || []);
        return;
      }
      if (msg.type === 'device-status') {
        const updated = msg.device as DeviceSummary;
        setDevices((prev) => {
          const idx = prev.findIndex((d) => d.deviceId === updated.deviceId);
          if (idx === -1) return [updated, ...prev];
          const copy = [...prev];
          copy[idx] = updated;
          return copy;
        });
        return;
      }
      if (msg.type === 'session-rejected') {
        setErrorMsg(String(msg.reason || 'Connection rejected'));
        return;
      }
      if (msg.type === 'session-established') {
        const eph = pendingEphRef.current;
        if (!eph) return;
        const sid = String(msg.sessionId);
        const key = await deriveBrowserSessionKey(
          eph.privateKey,
          String(msg.hostEphemeralPubKey),
          sid
        );
        sessionKeyRef.current = key;
        sessionIdRef.current = sid;
        sessionResumeRef.current = { sessionId: sid, token: String(msg.resumeToken) };
        setSessionId(sid);
        setConnectedHost({
          deviceId: String(msg.hostDeviceId),
          name: String(msg.hostName),
        });
        setPeerState('connected');
        setErrorMsg(null);
        setView('workspace');
        setWsTab('desktop');
        setTermOutput('');
        await sendEncrypted('control', { type: 'diagnostics-request' });
        await sendEncrypted('shell', { type: 'shell-open', shellId });
        await sendEncrypted('file', { type: 'fs-list', requestId: `r-${Date.now()}`, dirPath: '~' });
        return;
      }
      if (msg.type === 'session-peer-state') {
        setPeerState(msg.state === 'reconnecting' ? 'reconnecting' : 'connected');
        return;
      }
      if (msg.type === 'session-closed') {
        setSessionId(null);
        sessionIdRef.current = null;
        sessionKeyRef.current = null;
        setScreenActive(false);
        setFrame(null);
        setConnectedHost(null);
        setView('devices');
        return;
      }
      if (msg.type === 'relay-data' && msg.encrypted && sessionKeyRef.current) {
        try {
          const dec = await decryptBrowserJson<Record<string, unknown>>(
            sessionKeyRef.current,
            msg.encrypted as EncryptedEnvelope
          );
          handleSessionPayload(dec);
        } catch {
          // ignore undecryptable packet
        }
      }
    };

    ws.onclose = () => {
      if (pingInterval) window.clearInterval(pingInterval);
      setRelayState('reconnecting');
      reconnectAttemptRef.current += 1;
      const delay = Math.min(10_000, Math.round(500 * Math.pow(1.6, reconnectAttemptRef.current - 1)));
      reconnectTimerRef.current = window.setTimeout(() => void connectRelay(url), delay);
    };

    ws.onerror = () => {
      setRelayState('offline');
    };
  }, [handleSessionPayload, sendEncrypted, shellId]);

  useEffect(() => {
    void connectRelay(relayUrl);
    return () => {
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    termEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [termOutput]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    const el = viewportRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      await el.requestFullscreen();
      el.focus();
    } else {
      await document.exitFullscreen();
    }
  };

  const initiateConnection = async (deviceId: string, secret: string) => {
    setErrorMsg(null);
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      setErrorMsg('Relay server is not connected yet.');
      return;
    }
    const cleanId = deviceId.trim().toUpperCase();
    const cleanSecret = secret.trim();
    if (!cleanId) {
      setErrorMsg('Enter a Device ID or click a host card below.');
      return;
    }
    const eph = await generateBrowserEphemeralKeys();
    pendingEphRef.current = eph;
    ws.send(
      JSON.stringify({
        type: 'session-request',
        targetDeviceId: cleanId,
        pairingCode: cleanSecret ? cleanSecret.toUpperCase() : undefined,
        passphrase: cleanSecret || undefined,
        ephemeralPubKey: eph.publicKeyBase64,
        controllerName: 'WarpDeck Controller',
      })
    );
  };

  const disconnectSession = () => {
    if (wsRef.current && sessionIdRef.current) {
      wsRef.current.send(
        JSON.stringify({ type: 'session-close', sessionId: sessionIdRef.current, reason: 'user-disconnect' })
      );
    }
    setSessionId(null);
    sessionIdRef.current = null;
    sessionKeyRef.current = null;
    setConnectedHost(null);
    setScreenActive(false);
    setFrame(null);
    setView('devices');
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < buf.length; i += 1) binary += String.fromCharCode(buf[i]);
    const dataBase64 = btoa(binary);
    const sep = cwd.endsWith('/') || cwd.endsWith('\\') ? '' : '/';
    await sendEncrypted('file', {
      type: 'fs-write',
      requestId: `w-${Date.now()}`,
      filePath: `${cwd}${sep}${file.name}`,
      dataBase64,
    });
    e.target.value = '';
  };

  const onlineCount = devices.filter((d) => d.online).length;
  const garudaCount = devices.filter((d) => d.os === 'garuda').length;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">
            <Zap size={18} />
          </div>
          <div>
            <h1>WarpDeck</h1>
            <span>Remote Desktop & Dev SSH</span>
          </div>
        </div>

        <nav className="nav-list">
          <button className={`nav-btn ${view === 'devices' ? 'active' : ''}`} onClick={() => setView('devices')}>
            <Monitor size={16} /> Devices
          </button>
          <button
            className={`nav-btn ${view === 'workspace' ? 'active' : ''}`}
            disabled={!sessionId}
            onClick={() => setView('workspace')}
          >
            <Laptop size={16} /> Workspace {sessionId ? '●' : ''}
          </button>
          <button className={`nav-btn ${view === 'diagnostics' ? 'active' : ''}`} onClick={() => setView('diagnostics')}>
            <Activity size={16} /> Wayland & X11
          </button>
          <button className={`nav-btn ${view === 'host' ? 'active' : ''}`} onClick={() => setView('host')}>
            <Shield size={16} /> Host & Share
          </button>
          <button className={`nav-btn ${view === 'install' ? 'active' : ''}`} onClick={() => setView('install')}>
            <HardDrive size={16} /> Install & Self-Host
          </button>
        </nav>

        <div className="relay-card">
          <div className="relay-row">
            <span>
              <span
                className={`status-dot ${
                  relayState === 'connected' ? 'ok' : relayState === 'reconnecting' ? 'warn' : 'err'
                }`}
              />
              {relayState === 'connected'
                ? 'Relay Online'
                : relayState === 'reconnecting'
                ? 'Auto-Reconnecting'
                : 'Connecting'}
            </span>
            <span className="mono" style={{ color: 'var(--accent)' }}>
              {rttMs !== null ? `${rttMs} ms` : '—'}
            </span>
          </div>
          <div className="relay-row" style={{ color: 'var(--text-dim)', fontSize: 11 }}>
            <span>E2EE: X25519 + AES-256</span>
            <span>Drops: {reconnectCount}</span>
          </div>
          <input
            className="input mono"
            style={{ fontSize: 11, padding: '6px 8px' }}
            value={relayUrl}
            onChange={(e) => setRelayUrl(e.target.value)}
            aria-label="Relay server URL"
          />
          <button
            className="btn"
            style={{ fontSize: 11.5, padding: '6px 10px' }}
            onClick={() => {
              localStorage.setItem('warpdeck.relayUrl', relayUrl);
              void connectRelay(relayUrl);
            }}
          >
            <RefreshCw size={12} /> Reconnect Relay
          </button>
        </div>
      </aside>

      <main className="main">
        {view === 'devices' && (
          <div className="page">
            <div className="page-header">
              <div>
                <h2>Remote Devices</h2>
                <p>
                  Fast, persistent outbound sessions for macOS, Windows, Linux &amp; Garuda Linux (Wayland + X11).
                </p>
              </div>
              <button
                className="btn"
                onClick={() => wsRef.current?.send(JSON.stringify({ type: 'list-devices' }))}
              >
                <RefreshCw size={14} /> Refresh
              </button>
            </div>

            <div className="stats-row">
              <div className="stat-box">
                <div className="stat-label">Online Hosts</div>
                <div className="stat-value" style={{ color: 'var(--ok)' }}>
                  {onlineCount}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Garuda Rigs</div>
                <div className="stat-value" style={{ color: 'var(--garuda)' }}>
                  {garudaCount}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Relay Latency</div>
                <div className="stat-value" style={{ color: 'var(--accent)' }}>
                  {rttMs !== null ? `${rttMs}ms` : '—'}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Auto-Reconnects</div>
                <div className="stat-value">{reconnectCount}</div>
              </div>
            </div>

            <div className="card">
              <div className="card-title">
                <span>Quick Connect (Pairing Code or Unattended Passphrase)</span>
                <span className="badge badge-accent">
                  <Lock size={11} /> Zero-Knowledge E2EE
                </span>
              </div>
              <div className="connect-bar">
                <input
                  className="input mono"
                  placeholder="Device ID (e.g. WDK-742-918)"
                  autoComplete="off"
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void initiateConnection(targetId, secretInput);
                  }}
                />
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <input
                    className="input"
                    style={{ paddingRight: 38 }}
                    type={showSecret ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="6-char pairing code or unattended passphrase"
                    value={secretInput}
                    onChange={(e) => setSecretInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void initiateConnection(targetId, secretInput);
                    }}
                  />
                  <button
                    type="button"
                    aria-label={showSecret ? 'Hide code or passphrase' : 'Show code or passphrase'}
                    onClick={() => setShowSecret((v) => !v)}
                    style={{
                      position: 'absolute',
                      right: 8,
                      background: 'none',
                      border: 'none',
                      color: 'var(--text-dim)',
                      cursor: 'pointer',
                      display: 'grid',
                      placeItems: 'center',
                      padding: 4,
                    }}
                  >
                    {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                <button
                  className="btn btn-primary"
                  onClick={() => void initiateConnection(targetId, secretInput)}
                >
                  <Zap size={14} /> Connect
                </button>
              </div>
              {errorMsg && (
                <div className="alert alert-err" style={{ marginTop: 12 }}>
                  {errorMsg}
                </div>
              )}
            </div>

            <div className="card">
              <div className="card-title">
                <span>Registered Devices on Relay</span>
                <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{devices.length} total</span>
              </div>
              {devices.length === 0 ? (
                <div className="empty-state">
                  <Server size={28} color="var(--text-dim)" />
                  <div>No host agents are connected to this relay yet.</div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <button className="btn btn-primary" onClick={() => setView('install')}>
                      <Download size={14} /> Download WarpDeck App
                    </button>
                  </div>
                  <div className="code-block" style={{ maxWidth: '100%' }}>
                    {`node packages/agent/dist/cli.js --relay ${relayUrl} --name "Garuda Office PC" --unattended-pass "your-secret"`}
                  </div>
                </div>
              ) : (
                <div className="device-grid">
                  {devices.map((d) => (
                    <div className="device-card" key={d.deviceId}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 15 }}>{d.name}</div>
                          <div className="mono" style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>
                            {d.deviceId}
                          </div>
                        </div>
                        <span className={`badge ${d.online ? 'badge-ok' : 'badge-err'}`}>
                          {d.online ? 'Online' : 'Offline'}
                        </span>
                      </div>

                      <div className="badge-row">
                        <span className={`badge ${d.os === 'garuda' ? 'badge-garuda' : 'badge-accent'}`}>
                          {osLabel(d.os)}
                        </span>
                        <span className="badge badge-warn">{d.displayServer.toUpperCase()}</span>
                        {d.unattendedEnabled && (
                          <span className="badge badge-ok">Unattended</span>
                        )}
                      </div>

                      <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                        {d.distro} · {d.compositor} · {d.arch}
                      </div>

                      <button
                        className="btn btn-primary"
                        disabled={!d.online}
                        onClick={() => {
                          setTargetId(d.deviceId);
                          if (secretInput.trim()) void initiateConnection(d.deviceId, secretInput);
                        }}
                      >
                        <Zap size={13} /> {secretInput.trim() ? 'Connect Now' : 'Select Device'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {view === 'workspace' && connectedHost && (
          <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div className="telemetry-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ fontWeight: 700, fontSize: 15 }}>{connectedHost.name}</span>
                <span className="badge badge-ok">
                  <Lock size={11} /> E2EE
                </span>
                {diagnostics && (
                  <>
                    <span className={`badge ${diagnostics.isGaruda ? 'badge-garuda' : 'badge-accent'}`}>
                      {osLabel(diagnostics.os)}
                    </span>
                    <span className="badge badge-warn">{diagnostics.displayServer.toUpperCase()}</span>
                  </>
                )}
                {peerState === 'reconnecting' && (
                  <span className="badge badge-warn">Peer reconnecting — keeping session alive...</span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span className="mono" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  <Wifi size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  {rttMs ?? '—'}ms · {fps} FPS
                </span>
                <button
                  className="btn"
                  style={{ fontSize: 12, padding: '6px 10px' }}
                  onClick={() => setRemapCmdToCtrl((v) => !v)}
                >
                  ⌘→Ctrl: {remapCmdToCtrl ? 'ON' : 'OFF'}
                </button>
                <button className="btn btn-danger" style={{ padding: '6px 12px', fontSize: 12 }} onClick={disconnectSession}>
                  Disconnect
                </button>
              </div>
            </div>

            <div className="ws-tabs">
              <button className={`nav-btn ${wsTab === 'desktop' ? 'active' : ''}`} onClick={() => setWsTab('desktop')}>
                <Monitor size={14} /> Desktop
              </button>
              <button className={`nav-btn ${wsTab === 'terminal' ? 'active' : ''}`} onClick={() => setWsTab('terminal')}>
                <Terminal size={14} /> Terminal
              </button>
              <button className={`nav-btn ${wsTab === 'files' ? 'active' : ''}`} onClick={() => setWsTab('files')}>
                <Folder size={14} /> Files
              </button>
              <button className={`nav-btn ${wsTab === 'tunnels' ? 'active' : ''}`} onClick={() => setWsTab('tunnels')}>
                <Server size={14} /> Tunnels &amp; SSH
              </button>
            </div>

            <div className="page" style={{ flex: 1 }}>
              {wsTab === 'desktop' && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <select
                        className="select"
                        style={{ width: 190 }}
                        value={preset}
                        onChange={(e) => setPreset(e.target.value as QualityPresetId)}
                      >
                        <option value="crisp-text">Crisp Text (Dev 4:4:4)</option>
                        <option value="balanced">Balanced</option>
                        <option value="low-bandwidth">Low Bandwidth</option>
                      </select>
                      {!screenActive ? (
                        <button
                          className="btn btn-primary"
                          onClick={() => void sendEncrypted('control', { type: 'screen-start', preset })}
                        >
                          <Play size={13} /> Start Screen Stream
                        </button>
                      ) : (
                        <button
                          className="btn btn-danger"
                          onClick={() => void sendEncrypted('control', { type: 'screen-stop' })}
                        >
                          <Square size={13} /> Stop
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        className="btn"
                        onClick={() =>
                          void sendEncrypted('clipboard', { type: 'clipboard-get', requestId: `cb-${Date.now()}` })
                        }
                      >
                        <Clipboard size={13} /> Pull Clipboard
                      </button>
                      <button
                        className="btn"
                        onClick={async () => {
                          const text = await navigator.clipboard.readText();
                          await sendEncrypted('clipboard', {
                            type: 'clipboard-set',
                            requestId: `cb-${Date.now()}`,
                            text,
                          });
                        }}
                      >
                        <Clipboard size={13} /> Push Clipboard
                      </button>
                      <button
                        className="btn btn-primary"
                        onClick={() => void toggleFullscreen()}
                      >
                        {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                        {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontSize: 12, color: 'var(--text-dim)', fontWeight: 600 }}>Quick Keys:</span>
                    <button
                      className="btn"
                      style={{ padding: '5px 10px', fontSize: 12 }}
                      onClick={() =>
                        void sendEncrypted('control', {
                          type: 'input',
                          event: { kind: 'key', action: 'press', key: 'Tab', code: 'Tab', alt: true },
                        })
                      }
                    >
                      Alt+Tab (Switch App)
                    </button>
                    <button
                      className="btn"
                      style={{ padding: '5px 10px', fontSize: 12 }}
                      onClick={() =>
                        void sendEncrypted('control', {
                          type: 'input',
                          event: { kind: 'key', action: 'press', key: 'Super', code: 'MetaLeft', meta: true },
                        })
                      }
                    >
                      App Launcher (Super)
                    </button>
                    <button
                      className="btn"
                      style={{ padding: '5px 10px', fontSize: 12 }}
                      onClick={() =>
                        void sendEncrypted('control', {
                          type: 'input',
                          event: { kind: 'key', action: 'press', key: 'p', code: 'KeyP', ctrl: true, shift: true },
                        })
                      }
                    >
                      VS Code Palette (Ctrl+Shift+P)
                    </button>
                    <button
                      className="btn btn-primary"
                      style={{ padding: '5px 10px', fontSize: 12 }}
                      onClick={() => {
                        void sendEncrypted('shell', { type: 'shell-open', shellId });
                        void sendEncrypted('shell', {
                          type: 'shell-input',
                          shellId,
                          data: 'nohup code >/dev/null 2>&1 &\n',
                        });
                      }}
                    >
                      Open VS Code
                    </button>
                  </div>
                  {(screenStatusNote || clipNote) && (
                    <div className="alert alert-info">{screenStatusNote || clipNote}</div>
                  )}
                  <div
                    ref={viewportRef}
                    className={`viewport-frame ${isFullscreen ? 'is-fullscreen' : ''}`}
                    tabIndex={0}
                    style={{ outline: 'none' }}
                    onKeyDown={(e) => {
                      if (!frame) return;
                      if (e.key === 'Control' || e.key === 'Shift' || e.key === 'Alt' || e.key === 'Meta') return;
                      e.preventDefault();
                      const isMacBrowser = navigator.userAgent.includes('Mac');
                      const useCtrl = e.ctrlKey || (remapCmdToCtrl && isMacBrowser && e.metaKey);
                      const useMeta = remapCmdToCtrl && isMacBrowser ? false : e.metaKey;
                      void sendEncrypted('control', {
                        type: 'input',
                        event: {
                          kind: 'key',
                          action: 'press',
                          key: e.key,
                          code: e.code,
                          ctrl: useCtrl,
                          alt: e.altKey,
                          shift: e.shiftKey,
                          meta: useMeta,
                        },
                      });
                    }}
                  >
                    {frame ? (
                      <>
                        {isFullscreen && (
                          <div className="fullscreen-hud">
                            <button
                              className="btn"
                              style={{ padding: '5px 10px', fontSize: 12 }}
                              onClick={() =>
                                void sendEncrypted('control', {
                                  type: 'input',
                                  event: { kind: 'key', action: 'press', key: 'Tab', code: 'Tab', alt: true },
                                })
                              }
                            >
                              Alt+Tab
                            </button>
                            <button
                              className="btn"
                              style={{ padding: '5px 10px', fontSize: 12 }}
                              onClick={() => void toggleFullscreen()}
                            >
                              <Minimize2 size={13} /> Exit
                            </button>
                          </div>
                        )}
                        <img
                        src={frame.dataUrl}
                        alt="Remote desktop stream"
                        draggable={false}
                        onContextMenu={(e) => e.preventDefault()}
                        onMouseMove={(e) => {
                          const now = Date.now();
                          if (now - lastMouseMoveSentRef.current < 40) return;
                          lastMouseMoveSentRef.current = now;
                          const { x, y } = getImageNormalizedCoords(e.currentTarget, e.clientX, e.clientY);
                          void sendEncrypted('control', {
                            type: 'input',
                            event: { kind: 'mouse', action: 'move', x, y },
                          });
                        }}
                        onMouseDown={(e) => {
                          e.currentTarget.parentElement?.focus();
                          const { x, y } = getImageNormalizedCoords(e.currentTarget, e.clientX, e.clientY);
                          const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
                          void sendEncrypted('control', {
                            type: 'input',
                            event: { kind: 'mouse', action: 'down', x, y, button },
                          });
                        }}
                        onMouseUp={(e) => {
                          const { x, y } = getImageNormalizedCoords(e.currentTarget, e.clientX, e.clientY);
                          const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
                          void sendEncrypted('control', {
                            type: 'input',
                            event: { kind: 'mouse', action: 'up', x, y, button },
                          });
                        }}
                        onDoubleClick={(e) => {
                          const { x, y } = getImageNormalizedCoords(e.currentTarget, e.clientX, e.clientY);
                          void sendEncrypted('control', {
                            type: 'input',
                            event: { kind: 'mouse', action: 'dblclick', x, y, button: 'left' },
                          });
                        }}
                        onWheel={(e) => {
                          const { x, y } = getImageNormalizedCoords(e.currentTarget, e.clientX, e.clientY);
                          void sendEncrypted('control', {
                            type: 'input',
                            event: { kind: 'mouse', action: 'wheel', x, y, deltaY: e.deltaY },
                          });
                        }}
                      />
                      </>
                    ) : (
                      <div className="empty-state">
                        <Monitor size={34} color="var(--text-dim)" />
                        <div>Click <strong>Start Screen Stream</strong> to view the remote screen.</div>
                        <div style={{ fontSize: 12.5, maxWidth: 520 }}>
                          On Garuda Wayland, make sure <code>pipewire</code> + <code>xdg-desktop-portal</code> +{' '}
                          <code>spectacle</code> (KDE) or <code>grim</code> (Hyprland/Sway) is installed. For 60fps WebRTC P2P, use the WarpDeck Electron desktop app.
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {wsTab === 'terminal' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {['uname -a', 'echo $XDG_SESSION_TYPE', 'ls -la', 'git status'].map((cmd) => (
                      <button
                        key={cmd}
                        className="btn mono"
                        style={{ fontSize: 11.5, padding: '5px 10px' }}
                        onClick={() =>
                          void sendEncrypted('shell', { type: 'shell-input', shellId, data: `${cmd}\n` })
                        }
                      >
                        $ {cmd}
                      </button>
                    ))}
                    <button
                      className="btn"
                      style={{ marginLeft: 'auto' }}
                      onClick={() => void sendEncrypted('shell', { type: 'shell-open', shellId })}
                    >
                      Reattach Shell
                    </button>
                  </div>
                  <div className="terminal-box">
                    {termOutput || 'Waiting for remote shell output...'}
                    <div ref={termEndRef} />
                  </div>
                  <form
                    style={{ display: 'flex', gap: 8 }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void sendEncrypted('shell', { type: 'shell-input', shellId, data: `${termInput}\n` });
                      setTermInput('');
                    }}
                  >
                    <input
                      className="input mono"
                      placeholder="Type command and press Enter (runs inside persistent remote shell)..."
                      value={termInput}
                      onChange={(e) => setTermInput(e.target.value)}
                    />
                    <button className="btn btn-primary" type="submit">
                      Run
                    </button>
                  </form>
                </div>
              )}

              {wsTab === 'files' && (
                <div className="card">
                  <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      className="btn"
                      onClick={() => {
                        const parent = cwd.replace(/[\\/][^\\/]+$/, '') || '/';
                        void sendEncrypted('file', { type: 'fs-list', requestId: `r-${Date.now()}`, dirPath: parent });
                      }}
                    >
                      <ArrowUp size={14} /> Up
                    </button>
                    <input
                      className="input mono"
                      style={{ flex: 1, minWidth: 220 }}
                      value={cwd}
                      onChange={(e) => setCwd(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          void sendEncrypted('file', { type: 'fs-list', requestId: `r-${Date.now()}`, dirPath: cwd });
                        }
                      }}
                    />
                    <button
                      className="btn"
                      onClick={() => void sendEncrypted('file', { type: 'fs-list', requestId: `r-${Date.now()}`, dirPath: cwd })}
                    >
                      <RefreshCw size={13} /> Go
                    </button>
                    <label className="btn btn-primary" style={{ cursor: 'pointer' }}>
                      <Upload size={13} /> Upload
                      <input type="file" hidden onChange={(e) => void handleUploadFile(e)} />
                    </label>
                  </div>
                  {fsError && <div className="alert alert-err" style={{ marginBottom: 10 }}>{fsError}</div>}
                  <table className="file-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Size</th>
                        <th>Modified</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {files.map((f) => (
                        <tr key={f.path}>
                          <td>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                              {f.isDirectory ? <FolderOpen size={15} color="var(--accent)" /> : <FileText size={15} color="var(--text-dim)" />}
                              {f.isDirectory ? (
                                <button
                                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontWeight: 600 }}
                                  onClick={() =>
                                    void sendEncrypted('file', { type: 'fs-list', requestId: `r-${Date.now()}`, dirPath: f.path })
                                  }
                                >
                                  {f.name}
                                </button>
                              ) : (
                                f.name
                              )}
                            </span>
                          </td>
                          <td className="mono">{f.isDirectory ? '—' : formatBytes(f.size)}</td>
                          <td style={{ color: 'var(--text-dim)' }}>{new Date(f.modifiedAt).toLocaleString()}</td>
                          <td style={{ textAlign: 'right' }}>
                            {!f.isDirectory && (
                              <button
                                className="btn"
                                style={{ padding: '4px 9px', fontSize: 12 }}
                                onClick={() =>
                                  void sendEncrypted('file', { type: 'fs-read', requestId: `d-${Date.now()}`, filePath: f.path })
                                }
                              >
                                <Download size={12} /> Download
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {wsTab === 'tunnels' && (
                <div className="grid-2">
                  <div className="card">
                    <div className="card-title">Test Encrypted Localhost Tunnel</div>
                    <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
                      Probe any localhost port on your office PC (e.g. <code>22</code> SSH, <code>3000</code> Next.js,{' '}
                      <code>5173</code> Vite, <code>5432</code> Postgres) over the outbound E2EE relay without opening office router ports.
                    </p>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input
                        className="input mono"
                        value={tunnelPort}
                        onChange={(e) => setTunnelPort(e.target.value)}
                        placeholder="Port (e.g. 22)"
                      />
                      <button
                        className="btn btn-primary"
                        onClick={() =>
                          void sendEncrypted('tunnel', {
                            type: 'tunnel-open',
                            tunnelId: `t-${tunnelPort}-${Date.now()}`,
                            remoteHost: '127.0.0.1',
                            remotePort: Number(tunnelPort),
                          })
                        }
                      >
                        Probe Port
                      </button>
                    </div>
                    <div className="badge-row" style={{ marginTop: 12 }}>
                      {['22', '3000', '5173', '5432', '8080'].map((p) => (
                        <button key={p} className="btn mono" style={{ padding: '4px 9px', fontSize: 11.5 }} onClick={() => setTunnelPort(p)}>
                          :{p}
                        </button>
                      ))}
                    </div>
                    <div className="code-block" style={{ marginTop: 12, minHeight: 110 }}>
                      {tunnelLog.length ? tunnelLog.join('\n') : 'No tunnel probes run yet.'}
                    </div>
                  </div>
                  <div className="card">
                    <div className="card-title">
                      <span>Reverse SSH Jump Command (Office PC)</span>
                      <CopyButton text="ssh -N -R 2222:127.0.0.1:22 user@your-relay-vps.com -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes" />
                    </div>
                    <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
                      If your office blocks inbound traffic, run this outbound reverse SSH tunnel on your Garuda PC (or let WarpDeck Agent handle it automatically over port 443 WebSocket).
                    </p>
                    <div className="code-block">{`# On office Garuda PC (outbound only)
ssh -N -R 2222:127.0.0.1:22 \\
  -o ServerAliveInterval=30 \\
  -o ServerAliveCountMax=3 \\
  -o ExitOnForwardFailure=yes \\
  user@your-relay-vps.com

# On home MacBook / Windows / Linux
ssh -J user@your-relay-vps.com -p 2222 garuda-user@127.0.0.1`}</div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {view === 'diagnostics' && (
          <div className="page">
            <div className="page-header">
              <div>
                <h2>Garuda Linux — Wayland &amp; X11 Diagnostics</h2>
                <p>Built specifically to stop permission re-prompts, black screens, and choppy text on Arch &amp; Garuda.</p>
              </div>
              {sessionId && (
                <button
                  className="btn"
                  onClick={() => void sendEncrypted('control', { type: 'diagnostics-request' })}
                >
                  <RefreshCw size={14} /> Refresh Host Diagnostics
                </button>
              )}
            </div>

            {diagnostics ? (
              <div className="card">
                <div className="card-title">
                  <span>Live Host Report: {diagnostics.hostname}</span>
                  <div className="badge-row">
                    <span className={`badge ${diagnostics.isGaruda ? 'badge-garuda' : 'badge-accent'}`}>{diagnostics.distro}</span>
                    <span className="badge badge-warn">{diagnostics.displayServer.toUpperCase()}</span>
                    <span className="badge badge-ok">HW: {diagnostics.hardwareEncoder}</span>
                  </div>
                </div>
                <table className="file-table">
                  <thead>
                    <tr>
                      <th>Capability</th>
                      <th>Status</th>
                      <th>Detail / Install Hint</th>
                    </tr>
                  </thead>
                  <tbody>
                    {diagnostics.capabilities.map((c) => (
                      <tr key={c.name}>
                        <td style={{ fontWeight: 600 }}>{c.name}</td>
                        <td>
                          <span className={`badge ${c.available ? 'badge-ok' : 'badge-warn'}`}>
                            {c.available ? 'Ready' : 'Missing'}
                          </span>
                        </td>
                        <td style={{ color: 'var(--text-muted)' }}>
                          {c.detail}
                          {!c.available && c.installHint && (
                            <div className="mono" style={{ color: 'var(--accent)', marginTop: 4, fontSize: 11.5 }}>
                              $ {c.installHint}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="alert alert-info">
                Connect to any device to inspect its live OS, Wayland/X11 compositor, PipeWire, and hardware encoder status.
              </div>
            )}

            <div className="grid-2">
              <div className="card">
                <div className="card-title">
                  <span>Garuda Linux — Wayland Setup (KDE / Hyprland / Sway)</span>
                  <CopyButton text="sudo pacman -S --needed pipewire wireplumber xdg-desktop-portal xdg-desktop-portal-kde ydotool wl-clipboard spectacle grim ffmpeg openssh && sudo usermod -aG input $USER && sudo systemctl enable --now sshd && systemctl --user enable --now ydotool.service" />
                </div>
                <div className="code-block">{`# Install Wayland capture + unattended input deps
sudo pacman -S --needed \\
  pipewire wireplumber xdg-desktop-portal \\
  xdg-desktop-portal-kde ydotool wl-clipboard \\
  spectacle grim ffmpeg openssh

# Allow kernel uinput so mouse/keyboard work unattended
sudo usermod -aG input $USER
echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/80-uinput.rules
sudo udevadm control --reload-rules && sudo udevadm trigger

# Enable SSH (system) and ydotool (user service!)
sudo systemctl enable --now sshd
systemctl --user enable --now ydotool.service`}</div>
              </div>
              <div className="card">
                <div className="card-title">
                  <span>Garuda Linux — X11 Setup</span>
                  <CopyButton text="sudo pacman -S --needed xdotool xclip ffmpeg openssh && sudo systemctl enable --now sshd" />
                </div>
                <div className="code-block">{`# Install X11 fast capture + input injection
sudo pacman -S --needed xdotool xclip ffmpeg openssh

# Enable OpenSSH server for direct dev tunnels
sudo systemctl enable --now sshd

# Verify session type
echo $XDG_SESSION_TYPE`}</div>
              </div>
            </div>
          </div>
        )}

        {view === 'host' && (
          <div className="page">
            <div className="page-header">
              <div>
                <h2>Host &amp; Share Your Device</h2>
                <p>Run the outbound agent on your office Garuda PC so you can reach it anytime without opening router ports.</p>
              </div>
            </div>
            <div className="grid-2">
              <div className="card">
                <div className="card-title">
                  <span>1. Start Host Agent (Unattended Mode)</span>
                  <CopyButton text={`node packages/agent/dist/cli.js --relay ${relayUrl} --name "Garuda Office PC" --unattended-pass "CHANGE_ME_STRONG_PASS"`} />
                </div>
                <div className="code-block">{`# Starts persistent outbound connection with auto-reconnect
node packages/agent/dist/cli.js \\
  --relay ${relayUrl} \\
  --name "Garuda Office PC" \\
  --unattended-pass "CHANGE_ME_STRONG_PASS"`}</div>
              </div>
              <div className="card">
                <div className="card-title">2. Why It Doesn't Keep Dropping</div>
                <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--text-muted)', fontSize: 13.5, lineHeight: 1.7 }}>
                  <li><strong>Persistent outbound WebSocket</strong> — survives NAT timeouts and corporate firewalls.</li>
                  <li><strong>90s Relay Grace Period</strong> — brief Wi-Fi drops keep your session open instead of kicking you out.</li>
                  <li><strong>Exponential Backoff + Resume Token</strong> — reconnects automatically with zero login prompts.</li>
                  <li><strong>Saved Wayland Restore Token</strong> — stops KDE/Hyprland from re-prompting every session.</li>
                  <li><strong>End-to-End Encrypted (X25519 + AES-256-GCM)</strong> — the relay never sees your screen, files, or commands.</li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {view === 'install' && (
          <div className="page">
            <div className="page-header">
              <div>
                <h2>Download App &amp; Self-Host</h2>
                <p>Install WarpDeck directly on macOS, Windows, Linux, or Garuda Linux — or self-host the relay in one command.</p>
              </div>
              <a
                className="btn btn-primary"
                href="https://github.com/Sunil0517/warpdeck/releases/latest"
                target="_blank"
                rel="noreferrer"
                style={{ textDecoration: 'none' }}
              >
                <Download size={14} /> All GitHub Releases
              </a>
            </div>
            <div className="grid-2">
              <div className="card">
                <div className="card-title">
                  <span>macOS App (.dmg / .zip)</span>
                  <span className="badge badge-accent">Apple Silicon &amp; Intel</span>
                </div>
                <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
                  Install the native WarpDeck app from GitHub Releases (no Git or Node needed). Grant Screen Recording &amp; Accessibility only if hosting this Mac.
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <a
                    className="btn btn-primary"
                    href="https://github.com/Sunil0517/warpdeck/releases/latest"
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    <Download size={13} /> Download .dmg
                  </a>
                </div>
              </div>
              <div className="card">
                <div className="card-title">
                  <span>Windows App (.exe Installer)</span>
                  <span className="badge badge-accent">NSIS Setup</span>
                </div>
                <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
                  Run the Windows installer from GitHub Releases. Includes optional background startup registration for unattended access.
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <a
                    className="btn btn-primary"
                    href="https://github.com/Sunil0517/warpdeck/releases/latest"
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    <Download size={13} /> Download .exe
                  </a>
                </div>
              </div>
              <div className="card">
                <div className="card-title">
                  <span>Garuda Linux &amp; Linux (.AppImage / .deb)</span>
                  <span className="badge badge-garuda">Wayland &amp; X11</span>
                </div>
                <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 0 }}>
                  Download <code>.AppImage</code> (works directly on Garuda / Arch) or <code>.deb</code>, then install Wayland/X11 system input tools once:
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                  <a
                    className="btn btn-primary"
                    href="https://github.com/Sunil0517/warpdeck/releases/latest"
                    target="_blank"
                    rel="noreferrer"
                    style={{ textDecoration: 'none' }}
                  >
                    <Download size={13} /> Download .AppImage
                  </a>
                  <CopyButton text="sudo pacman -S --needed pipewire wireplumber xdg-desktop-portal xdg-desktop-portal-kde ydotool wl-clipboard spectacle grim ffmpeg openssh && sudo usermod -aG input $USER && sudo systemctl enable --now sshd && systemctl --user enable --now ydotool.service" label="Copy Garuda Deps" />
                </div>
                <div className="code-block">{`# Wayland input & capture deps (Garuda / Arch, one time)
sudo pacman -S --needed ydotool wl-clipboard pipewire xdg-desktop-portal spectacle
sudo usermod -aG input $USER
sudo systemctl enable --now sshd
systemctl --user enable --now ydotool.service

# Run downloaded AppImage (avoids Dolphin security block)
chmod +x ~/Downloads/WarpDeck-*.AppImage
~/Downloads/WarpDeck-*.AppImage`}</div>
              </div>
              <div className="card">
                <div className="card-title">
                  <span>Self-Host Relay Server (Docker / Source)</span>
                  <CopyButton text="git clone https://github.com/Sunil0517/warpdeck.git && cd warpdeck && docker compose up -d --build" />
                </div>
                <div className="code-block">{`# Host your own relay on any VPS
git clone https://github.com/Sunil0517/warpdeck.git
cd warpdeck
docker compose up -d --build

# Point all users' apps to:
wss://your-domain.com/ws`}</div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
