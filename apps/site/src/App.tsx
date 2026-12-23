import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Github,
  Laptop,
  Lock,
  Monitor,
  RefreshCw,
  Server,
  ShieldCheck,
  Terminal,
  Wifi,
  Zap,
} from 'lucide-react';

interface ReleaseAsset {
  name: string;
  size: number;
  download_count: number;
  browser_download_url: string;
}

interface LatestRelease {
  tag_name: string;
  published_at: string;
  html_url: string;
  assets: ReleaseAsset[];
}

type DetectedOs = 'macos' | 'windows' | 'linux' | 'unknown';
type SetupTab = 'lan' | 'remote' | 'garuda' | 'docker';

const REPO_URL = 'https://github.com/Sunil0517/warpdeck';
const RELEASES_URL = `${REPO_URL}/releases/latest`;
const GARUDA_DEPS_CMD =
  'sudo pacman -S --needed pipewire wireplumber xdg-desktop-portal xdg-desktop-portal-kde ydotool wl-clipboard spectacle grim ffmpeg openssh && sudo usermod -aG input $USER && sudo systemctl enable --now sshd && systemctl --user enable --now ydotool.service';

function formatSize(bytes: number): string {
  if (!bytes) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function detectClientOs(): DetectedOs {
  if (typeof navigator === 'undefined') return 'unknown';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('mac')) return 'macos';
  if (ua.includes('win')) return 'windows';
  if (ua.includes('linux')) return 'linux';
  return 'unknown';
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="btn btn-sm"
      type="button"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? 'Copied' : label}
    </button>
  );
}

function findAsset(assets: ReleaseAsset[], matcher: (name: string) => boolean): ReleaseAsset | undefined {
  return assets.find((a) => matcher(a.name.toLowerCase()));
}

export default function App() {
  const [release, setRelease] = useState<LatestRelease | null>(null);
  const [releaseLoading, setReleaseLoading] = useState(true);
  const [setupTab, setSetupTab] = useState<SetupTab>('garuda');
  const detectedOs = useMemo(detectClientOs, []);

  useEffect(() => {
    let active = true;
    fetch('https://api.github.com/repos/Sunil0517/warpdeck/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: LatestRelease | null) => {
        if (active && data && data.tag_name) setRelease(data);
      })
      .catch(() => {
        // graceful fallback to releases/latest link
      })
      .finally(() => {
        if (active) setReleaseLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const assets = release?.assets ?? [];
  const macDmg = findAsset(assets, (n) => n.endsWith('.dmg'));
  const macZip = findAsset(assets, (n) => n.endsWith('.zip') && (n.includes('mac') || n.includes('arm64') || n.includes('darwin')));
  const winExe = findAsset(assets, (n) => n.endsWith('.exe'));
  const linuxAppImage = findAsset(assets, (n) => n.endsWith('.appimage'));
  const linuxDeb = findAsset(assets, (n) => n.endsWith('.deb'));

  const totalDownloads = assets.reduce((sum, a) => sum + (a.download_count || 0), 0);

  const primaryCta = useMemo(() => {
    if (detectedOs === 'macos') {
      return { label: 'Download for macOS (.dmg)', href: macDmg?.browser_download_url || '#downloads', asset: macDmg };
    }
    if (detectedOs === 'windows') {
      return { label: 'Download for Windows (.exe)', href: winExe?.browser_download_url || '#downloads', asset: winExe };
    }
    if (detectedOs === 'linux') {
      return {
        label: 'Download for Linux & Garuda (.AppImage)',
        href: linuxAppImage?.browser_download_url || '#downloads',
        asset: linuxAppImage,
      };
    }
    return { label: 'Download WarpDeck', href: '#downloads', asset: undefined };
  }, [detectedOs, macDmg, winExe, linuxAppImage]);

  const versionLabel = release?.tag_name ?? 'v0.1.2';
  const macDmgUrl =
    macDmg?.browser_download_url ||
    `${REPO_URL}/releases/download/v0.1.2/WarpDeck-0.1.0-arm64.dmg`;
  const macDmgName = macDmg?.name || 'WarpDeck-0.1.0-arm64.dmg';
  const winExeUrl =
    winExe?.browser_download_url ||
    `${REPO_URL}/releases/download/v0.1.2/WarpDeck.Setup.0.1.0.exe`;
  const winExeName = winExe?.name || 'WarpDeck.Setup.0.1.0.exe';
  const appImageUrl =
    linuxAppImage?.browser_download_url ||
    `${REPO_URL}/releases/download/v0.1.2/WarpDeck-0.1.0.AppImage`;
  const appImageName = linuxAppImage?.name || 'WarpDeck-0.1.0.AppImage';
  const debUrl =
    linuxDeb?.browser_download_url ||
    `${REPO_URL}/releases/download/v0.1.2/WarpDeck-0.1.0.deb`;
  const debName = linuxDeb?.name || 'WarpDeck-0.1.0.deb';

  const garudaRunCmd = `mkdir -p ~/Downloads
curl -L -o ~/Downloads/${appImageName} "${appImageUrl}"
chmod +x ~/Downloads/${appImageName}
~/Downloads/${appImageName}`;

  const garudaWaylandCmd = `sudo pacman -S --needed pipewire wireplumber xdg-desktop-portal xdg-desktop-portal-kde ydotool wl-clipboard spectacle grim ffmpeg openssh
sudo usermod -aG input $USER
echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/80-uinput.rules
sudo udevadm control --reload-rules && sudo udevadm trigger
sudo systemctl enable --now sshd
systemctl --user daemon-reload
systemctl --user enable --now ydotool.service`;

  const ubuntuInstallCmd = `mkdir -p ~/Downloads
curl -L -o ~/Downloads/${debName} "${debUrl}"
sudo apt install ~/Downloads/${debName}`;

  const macFixCmd = `curl -L -o ~/Downloads/${macDmgName} "${macDmgUrl}"
xattr -c ~/Downloads/${macDmgName}
open ~/Downloads/${macDmgName}`;

  const macAfterDragCmd = `xattr -cr /Applications/WarpDeck.app
codesign --force --deep --sign - /Applications/WarpDeck.app
open /Applications/WarpDeck.app`;

  return (
    <div className="page-bg">
      <header className="nav">
        <div className="container nav-inner">
          <a href="#" className="brand">
            <span className="brand-mark">
              <Zap size={18} />
            </span>
            <span>WarpDeck</span>
          </a>
          <nav className="nav-links">
            <a href="#downloads">Downloads</a>
            <a href="#features">Features</a>
            <a href="#setup">Quick Setup</a>
            <a href="#security">Security</a>
          </nav>
          <div className="nav-actions">
            <a className="btn btn-sm" href={REPO_URL} target="_blank" rel="noreferrer">
              <Github size={14} /> GitHub
            </a>
            <a className="btn btn-primary btn-sm" href="#downloads">
              <Download size={14} /> Download
            </a>
          </div>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="hero container">
          <div className="pill">
            <span className="pill-dot" />
            <span>
              {release
                ? `${versionLabel} Released · Free & Open Source`
                : releaseLoading
                ? `${versionLabel} · Open Source Remote Desktop`
                : `${versionLabel} · Free & Open Source`}
            </span>
          </div>
          <h1>
            Control your dev PC from anywhere —{' '}
            <span className="gradient-text">without the lag or drops.</span>
          </h1>
          <p className="hero-sub">
            Fast, end-to-end encrypted remote desktop and SSH dev-tunnel built for{' '}
            <strong>macOS, Windows, Linux, and Garuda Linux (Wayland &amp; X11)</strong>. Reconnects automatically,
            remaps Mac <strong>⌘ → Ctrl</strong>, and works behind locked-down office networks.
          </p>

          <div className="hero-cta">
            <a
              className="btn btn-primary btn-lg"
              href={primaryCta.href}
              {...(primaryCta.href.startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {})}
            >
              <Download size={17} /> {primaryCta.label}
              {primaryCta.asset ? ` · ${formatSize(primaryCta.asset.size)}` : ''}
            </a>
            <a className="btn btn-lg" href="#downloads">
              All Platforms
            </a>
            <a className="btn btn-lg" href={REPO_URL} target="_blank" rel="noreferrer">
              <Github size={17} /> View Source
            </a>
          </div>

          <div className="os-row">
            <a href="#downloads">macOS (.dmg)</a>
            <span>·</span>
            <a href="#downloads">Windows (.exe)</a>
            <span>·</span>
            <a href="#downloads">Garuda Linux (Wayland &amp; X11)</a>
            <span>·</span>
            <a href="#downloads">Ubuntu / Debian (.deb)</a>
            {totalDownloads > 0 && (
              <>
                <span>·</span>
                <span style={{ color: 'var(--ok)' }}>{totalDownloads.toLocaleString()} downloads</span>
              </>
            )}
          </div>

          {/* Product Preview */}
          <div className="preview-wrap" aria-label="WarpDeck Workspace Preview">
            <div className="preview-topbar">
              <div className="window-dots">
                <span style={{ background: '#f87171' }} />
                <span style={{ background: '#fbbf24' }} />
                <span style={{ background: '#34d399' }} />
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <span className="badge badge-ok">
                  <Lock size={11} /> E2EE · X25519 + AES-256-GCM
                </span>
                <span className="badge badge-garuda">Garuda Linux</span>
                <span className="badge badge-warn">WAYLAND</span>
                <span className="badge badge-accent">⌘ → Ctrl ON</span>
              </div>
            </div>
            <div className="preview-body">
              <div className="preview-sidebar">
                <div className="preview-nav-item active">
                  <Monitor size={15} /> Desktop
                </div>
                <div className="preview-nav-item">
                  <Terminal size={15} /> Terminal
                </div>
                <div className="preview-nav-item">
                  <FolderOpen size={15} /> Files (SHA-256)
                </div>
                <div className="preview-nav-item">
                  <Server size={15} /> Tunnels &amp; SSH
                </div>
                <div className="preview-nav-item">
                  <ShieldCheck size={15} /> Wayland &amp; X11
                </div>
              </div>
              <div className="preview-main">
                <div className="telemetry-strip">
                  <div style={{ fontWeight: 700 }}>
                    Garuda Office Rig <span style={{ color: 'var(--text-dim)', fontWeight: 500 }}>· WDK-391-139</span>
                  </div>
                  <div style={{ display: 'flex', gap: 12, fontSize: 12.5, fontFamily: 'var(--font-mono)' }}>
                    <span style={{ color: 'var(--ok)' }}>● Connected</span>
                    <span style={{ color: 'var(--accent)' }}>1ms RTT</span>
                    <span style={{ color: 'var(--text-muted)' }}>KWin Wayland</span>
                  </div>
                </div>
                <div className="preview-grid">
                  <div className="mock-term">
                    <div style={{ color: '#34d399' }}>sunil@garuda ~/projects/app</div>
                    <div>$ warpdeck-agent --diagnostics</div>
                    <div style={{ color: '#38bdf8' }}>  displayServer : wayland (KWin Plasma)</div>
                    <div style={{ color: '#a78bfa' }}>  input         : ydotool + uinput ready</div>
                    <div style={{ color: '#34d399' }}>  clipboard     : wl-clipboard synced</div>
                    <div>$ nohup code . &amp; <span style={{ color: '#64738d' }}># opens VS Code live</span></div>
                  </div>
                  <div className="mock-metrics">
                    <div className="metric-box">
                      <label>Latency</label>
                      <div style={{ color: 'var(--accent)' }}>1–3 ms</div>
                    </div>
                    <div className="metric-box">
                      <label>Grace Period</label>
                      <div style={{ color: 'var(--ok)' }}>90 sec</div>
                    </div>
                    <div className="metric-box">
                      <label>Encryption</label>
                      <div style={{ color: 'var(--garuda)' }}>AES-256</div>
                    </div>
                    <div className="metric-box">
                      <label>Reconnect</label>
                      <div>Auto</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Downloads */}
        <section id="downloads" className="section container">
          <div className="section-head">
            <h2>Download for every device</h2>
            <p>
              Install directly from GitHub Releases — no Git clone or Node build needed. Pick your platform below.
            </p>
          </div>

          {!release && !releaseLoading && (
            <div
              style={{
                maxWidth: 760,
                margin: '0 auto 24px',
                padding: '13px 16px',
                borderRadius: 12,
                border: '1px solid rgba(251, 191, 36, 0.32)',
                background: 'rgba(251, 191, 36, 0.08)',
                color: 'var(--warn)',
                fontSize: 13.5,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <span>
                The latest release ({versionLabel}) is currently building on GitHub Actions. Download buttons below link straight to Releases.
              </span>
              <a className="btn btn-sm" href={`${REPO_URL}/actions`} target="_blank" rel="noreferrer">
                View Build Status <ExternalLink size={12} />
              </a>
            </div>
          )}

          <div className="dl-grid">
            {/* macOS */}
            <div className={`dl-card ${detectedOs === 'macos' ? 'detected' : ''}`}>
              <div className="dl-head">
                <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                  <div className="dl-icon">
                    <Laptop size={22} color="var(--accent)" />
                  </div>
                  <div>
                    <h3 className="dl-title">macOS</h3>
                    <p className="dl-sub">Apple Silicon &amp; Intel · macOS 12+</p>
                  </div>
                </div>
                {detectedOs === 'macos' && <span className="badge badge-accent">Your Device</span>}
              </div>
              <div className="dl-actions">
                <a className="btn btn-primary" href={macDmgUrl} target="_blank" rel="noreferrer">
                  <Download size={14} /> Download .dmg
                </a>
                <a
                  className="btn"
                  href={macZip?.browser_download_url || RELEASES_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  .zip
                </a>
              </div>
              <div className="asset-meta">
                {macDmg ? `${macDmgName} · ${formatSize(macDmg.size)}` : `${macDmgName} (${versionLabel})`}
              </div>
              <div className="dl-step-title">Step 1 — Download without Gatekeeper "Move to Trash"</div>
              <div className="code-wrap">
                <pre className="code-block">{macFixCmd}</pre>
                <div className="code-copy">
                  <CopyButton text={macFixCmd} label="Copy" />
                </div>
              </div>
              <div className="dl-step-title">Step 2 — Drag to Applications, then sign locally &amp; open</div>
              <div className="code-wrap">
                <pre className="code-block">{macAfterDragCmd}</pre>
                <div className="code-copy">
                  <CopyButton text={macAfterDragCmd} label="Copy" />
                </div>
              </div>
              <p className="dl-desc" style={{ fontSize: 12.5 }}>
                Because this open-source build isn&apos;t Apple-notarized yet, clearing quarantine prevents macOS from auto-blocking or moving it to Trash. Hosting this Mac? Enable <strong>Screen Recording</strong> and <strong>Accessibility</strong> in System Settings → Privacy &amp; Security.
              </p>
            </div>

            {/* Windows */}
            <div className={`dl-card ${detectedOs === 'windows' ? 'detected' : ''}`}>
              <div className="dl-head">
                <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                  <div className="dl-icon">
                    <Monitor size={22} color="#60a5fa" />
                  </div>
                  <div>
                    <h3 className="dl-title">Windows</h3>
                    <p className="dl-sub">Windows 10 / 11 · x64 NSIS Installer</p>
                  </div>
                </div>
                {detectedOs === 'windows' && <span className="badge badge-accent">Your Device</span>}
              </div>
              <div className="dl-actions">
                <a className="btn btn-primary" href={winExeUrl} target="_blank" rel="noreferrer">
                  <Download size={14} /> Download .exe
                </a>
                <a className="btn" href={RELEASES_URL} target="_blank" rel="noreferrer">
                  Release Notes <ExternalLink size={13} />
                </a>
              </div>
              <div className="asset-meta">
                {winExe ? `${winExeName} · ${formatSize(winExe.size)}` : `${winExeName} (${versionLabel})`}
              </div>
              <div className="dl-step-title">Install Steps</div>
              <ol className="step-list">
                <li>Download <code>{winExeName}</code> above.</li>
                <li>Double-click the installer to launch setup.</li>
                <li>If SmartScreen warns (unsigned build), click <strong>More info → Run anyway</strong>.</li>
                <li>Finish the wizard and open <strong>WarpDeck</strong> from the Start Menu.</li>
              </ol>
              <p className="dl-desc" style={{ fontSize: 12.5 }}>
                For unattended startup, run <code>packaging/windows/install-windows.ps1</code> in PowerShell.
              </p>
            </div>

            {/* Garuda Linux */}
            <div className={`dl-card featured ${detectedOs === 'linux' ? 'detected' : ''}`}>
              <div className="dl-head">
                <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                  <div className="dl-icon">
                    <Zap size={22} color="var(--garuda)" />
                  </div>
                  <div>
                    <h3 className="dl-title">Garuda Linux (Wayland &amp; X11)</h3>
                    <p className="dl-sub">Arch-based · KDE Plasma, Hyprland, Sway, XFCE</p>
                  </div>
                </div>
                <span className="badge badge-garuda">Recommended</span>
              </div>
              <div className="dl-actions">
                <a className="btn btn-primary" href={appImageUrl} target="_blank" rel="noreferrer">
                  <Download size={14} /> Download .AppImage
                </a>
                <a
                  className="btn"
                  href={`${REPO_URL}/blob/main/packaging/garuda/PKGBUILD`}
                  target="_blank"
                  rel="noreferrer"
                >
                  PKGBUILD
                </a>
              </div>
              <div className="asset-meta">
                {linuxAppImage ? `${appImageName} · ${formatSize(linuxAppImage.size)}` : `${appImageName} (${versionLabel})`}
              </div>
              <div className="dl-step-title">Step 1 — Download &amp; Launch (avoids Dolphin security block)</div>
              <div className="code-wrap">
                <pre className="code-block">{garudaRunCmd}</pre>
                <div className="code-copy">
                  <CopyButton text={garudaRunCmd} label="Copy" />
                </div>
              </div>
              <div className="dl-step-title">Step 2 — Wayland Mouse/Keyboard Setup (one time, fish ready)</div>
              <div className="code-wrap">
                <pre className="code-block">{garudaWaylandCmd}</pre>
                <div className="code-copy">
                  <CopyButton text={garudaWaylandCmd} label="Copy" />
                </div>
              </div>
              <p className="dl-desc" style={{ fontSize: 12.5 }}>
                Log out and back in <strong>once</strong> for the <code>input</code> group. If FUSE is missing, run <code>sudo pacman -S --needed fuse2</code> or append <code>--appimage-extract-and-run</code>.
              </p>
            </div>

            {/* General Linux */}
            <div className="dl-card">
              <div className="dl-head">
                <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                  <div className="dl-icon">
                    <Server size={22} color="var(--ok)" />
                  </div>
                  <div>
                    <h3 className="dl-title">Linux (Ubuntu / Debian / Fedora)</h3>
                    <p className="dl-sub">x86_64 · AppImage &amp; .deb Package</p>
                  </div>
                </div>
                <span className="badge badge-ok">Wayland + X11</span>
              </div>
              <div className="dl-actions">
                <a className="btn btn-primary" href={debUrl} target="_blank" rel="noreferrer">
                  <Download size={14} /> Download .deb
                </a>
                <a className="btn" href={appImageUrl} target="_blank" rel="noreferrer">
                  .AppImage
                </a>
              </div>
              <div className="asset-meta">
                {linuxDeb ? `${debName} · ${formatSize(linuxDeb.size)}` : `${debName} (${versionLabel})`}
              </div>
              <div className="dl-step-title">Install Steps (.deb — Ubuntu / Debian)</div>
              <div className="code-wrap">
                <pre className="code-block">{ubuntuInstallCmd}</pre>
                <div className="code-copy">
                  <CopyButton text={ubuntuInstallCmd} label="Copy" />
                </div>
              </div>
              <ol className="step-list">
                <li><strong>On X11:</strong> install <code>sudo apt install xdotool xclip ffmpeg</code>.</li>
                <li><strong>On Wayland:</strong> install <code>sudo apt install ydotool wl-clipboard pipewire xdg-desktop-portal</code> and run <code>systemctl --user enable --now ydotool.service</code>.</li>
                <li><strong>Fedora / other distros:</strong> use the <code>.AppImage</code> button with <code>chmod +x</code>.</li>
              </ol>
            </div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="section container">
          <div className="section-head">
            <h2>Built for developers who work remotely</h2>
            <p>
              Everything RustDesk and AnyDesk got wrong on Garuda Wayland — fast, crisp, persistent, and yours to self-host.
            </p>
          </div>
          <div className="feat-grid">
            <div className="feat-card">
              <RefreshCw size={20} color="var(--ok)" />
              <h3>Auto-Reconnecting Sessions</h3>
              <p>
                Exponential backoff, resume tokens, and a 90-second relay grace period keep your work alive across Wi-Fi blips and laptop sleep.
              </p>
            </div>
            <div className="feat-card">
              <Zap size={20} color="var(--garuda)" />
              <h3>Garuda Wayland &amp; X11 Ready</h3>
              <p>
                Detects KWin, Hyprland, Sway, and XFCE automatically. Supports pixel-accurate mouse move, drag/select, scroll, and keyboard shortcuts via ydotool or xdotool.
              </p>
            </div>
            <div className="feat-card">
              <Terminal size={20} color="var(--accent)" />
              <h3>Built-in Shell, Files &amp; SSH</h3>
              <p>
                Persistent remote terminal, SHA-256-verified file uploads/downloads, and encrypted localhost port forwarding (<code>:22</code>, <code>:3000</code>, <code>:5173</code>, <code>:5432</code>).
              </p>
            </div>
            <div className="feat-card">
              <Laptop size={20} color="#60a5fa" />
              <h3>Mac ⌘ → Linux Ctrl + Quick Keys</h3>
              <p>
                One-click <strong>Alt+Tab</strong>, <strong>Super</strong>, <strong>Ctrl+Shift+P</strong>, and <strong>Open VS Code</strong> buttons so MacBook shortcuts never get trapped locally.
              </p>
            </div>
            <div className="feat-card">
              <Wifi size={20} color="var(--warn)" />
              <h3>Works Behind Office NAT</h3>
              <p>
                Host dials outbound over a single encrypted WebSocket. Zero inbound router port forwarding or corporate VPN changes required.
              </p>
            </div>
            <div className="feat-card">
              <Lock size={20} color="var(--ok)" />
              <h3>Zero-Knowledge E2EE</h3>
              <p>
                Fresh ephemeral <strong>X25519</strong> key exchange + <strong>HKDF-SHA256</strong> + <strong>AES-256-GCM</strong> between your browser and host. The relay can never read your traffic.
              </p>
            </div>
          </div>
        </section>

        {/* Quick Setup Tabs */}
        <section id="setup" className="section container">
          <div className="section-head">
            <h2>Up and running in 2 minutes</h2>
            <p>Choose how you want to connect your machines.</p>
          </div>
          <div className="tabs">
            <button className={`tab-btn ${setupTab === 'garuda' ? 'active' : ''}`} onClick={() => setSetupTab('garuda')}>
              Garuda Wayland &amp; X11
            </button>
            <button className={`tab-btn ${setupTab === 'lan' ? 'active' : ''}`} onClick={() => setSetupTab('lan')}>
              Same Wi-Fi / LAN
            </button>
            <button className={`tab-btn ${setupTab === 'remote' ? 'active' : ''}`} onClick={() => setSetupTab('remote')}>
              Home → Office (Anywhere)
            </button>
            <button className={`tab-btn ${setupTab === 'docker' ? 'active' : ''}`} onClick={() => setSetupTab('docker')}>
              Self-Host Relay (Docker)
            </button>
          </div>

          <div className="setup-panel">
            {setupTab === 'garuda' && (
              <>
                <h3 style={{ margin: 0 }}>Garuda Linux Host Setup</h3>
                <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14 }}>
                  Install Wayland/X11 capture and unattended mouse/keyboard dependencies once, then connect to your relay.
                </p>
                <div className="code-wrap">
                  <pre className="code-block">{`# 1. Install Wayland + X11 tools on Garuda
${GARUDA_DEPS_CMD}

# 2. Log out & back in once so 'input' group activates, then launch AppImage:
chmod +x ~/Downloads/WarpDeck-*.AppImage
~/Downloads/WarpDeck-*.AppImage`}</pre>
                  <div className="code-copy">
                    <CopyButton text={GARUDA_DEPS_CMD} />
                  </div>
                </div>
              </>
            )}
            {setupTab === 'lan' && (
              <>
                <h3 style={{ margin: 0 }}>Same Network (Zero Cloud Needed)</h3>
                <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14 }}>
                  Run the relay on your Mac/home PC, point your Garuda/Windows host at your local IP, and open <code>http://127.0.0.1:8787</code>.
                </p>
                <div className="code-wrap">
                  <pre className="code-block">{`# On controller machine
npm run start:relay

# On remote PC (replace with controller LAN IP)
node packages/agent/dist/cli.js --relay ws://YOUR_LAN_IP:8787/ws --name "Office PC" --unattended-pass "strong-pass"`}</pre>
                  <div className="code-copy">
                    <CopyButton text="npm run start:relay" />
                  </div>
                </div>
              </>
            )}
            {setupTab === 'remote' && (
              <>
                <h3 style={{ margin: 0 }}>Connect Home → Office Over the Internet</h3>
                <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14 }}>
                  Put the Docker relay on any small VPS with HTTPS/WSS (<code>wss://your-domain.com/ws</code>). Your office PC dials out automatically with no router changes.
                </p>
                <div className="code-wrap">
                  <pre className="code-block">{`# Enable unattended background agent on Linux / Garuda
systemctl --user enable --now warpdeck-agent.service

# Open from any Mac, Windows, or Linux browser
https://your-domain.com`}</pre>
                  <div className="code-copy">
                    <CopyButton text="systemctl --user enable --now warpdeck-agent.service" />
                  </div>
                </div>
              </>
            )}
            {setupTab === 'docker' && (
              <>
                <h3 style={{ margin: 0 }}>Self-Host the Relay Server</h3>
                <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14 }}>
                  Host WarpDeck for yourself and your whole team in one command. Serves both the WebSocket relay and the web controller UI on port 8787.
                </p>
                <div className="code-wrap">
                  <pre className="code-block">{`git clone https://github.com/Sunil0517/warpdeck.git
cd warpdeck
docker compose up -d --build`}</pre>
                  <div className="code-copy">
                    <CopyButton text="git clone https://github.com/Sunil0517/warpdeck.git && cd warpdeck && docker compose up -d --build" />
                  </div>
                </div>
              </>
            )}
          </div>
        </section>

        {/* Security */}
        <section id="security" className="section container" style={{ paddingTop: 24 }}>
          <div
            className="dl-card"
            style={{
              background: 'linear-gradient(120deg, rgba(52, 211, 153, 0.08), rgba(56, 189, 248, 0.06))',
              borderColor: 'rgba(52, 211, 153, 0.25)',
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 20,
            }}
          >
            <div style={{ maxWidth: 680 }}>
              <div className="badge badge-ok" style={{ marginBottom: 10 }}>
                <ShieldCheck size={12} /> Security by Design
              </div>
              <h3 style={{ margin: '0 0 8px', fontSize: 22 }}>
                End-to-end encrypted. Open source. Zero telemetry.
              </h3>
              <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14.5, lineHeight: 1.6 }}>
                Every session negotiates a fresh ephemeral <strong>X25519</strong> keypair and encrypts screen frames, input events, shell output, files, and port tunnels with <strong>AES-256-GCM</strong>. Device keys (<code>Ed25519</code>) and <code>scrypt</code>-hashed passphrases never leave your machine.
              </p>
            </div>
            <a className="btn btn-lg" href={REPO_URL} target="_blank" rel="noreferrer">
              <Github size={16} /> Inspect Code on GitHub
            </a>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div className="container footer-inner">
          <div>
            <strong>WarpDeck</strong> · MIT License · Built for macOS, Windows, Linux &amp; Garuda Linux
          </div>
          <div className="footer-links">
            <a href="#downloads">Downloads</a>
            <a href={RELEASES_URL} target="_blank" rel="noreferrer">
              Releases
            </a>
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
