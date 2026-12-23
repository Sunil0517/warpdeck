import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import type { CapabilityCheck, DisplayServer, HostDiagnostics, OperatingSystem } from '@warpdeck/shared';
import { hasWaylandRestoreToken } from './config.js';

export interface DetectionContext {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  osReleaseText?: string;
  which?: (cmd: string) => string | undefined;
  configDir?: string;
}

function defaultWhich(cmd: string): string | undefined {
  try {
    const tool = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(tool, [cmd], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
    return out.split(/\r?\n/)[0] || undefined;
  } catch {
    return undefined;
  }
}

function readOsRelease(): string {
  for (const file of ['/etc/os-release', '/usr/lib/os-release']) {
    try {
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    } catch {
      // ignore
    }
  }
  return '';
}

function parseOsReleaseField(text: string, key: string): string {
  const match = text.match(new RegExp(`^${key}=["']?([^"'\\n]+)["']?`, 'm'));
  return match ? match[1].trim() : '';
}

export function detectDisplayServer(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): DisplayServer {
  if (platform === 'darwin') return 'quartz';
  if (platform === 'win32') return 'win32';
  const sessionType = (env.XDG_SESSION_TYPE || '').toLowerCase();
  if (sessionType === 'wayland' || env.WAYLAND_DISPLAY) return 'wayland';
  if (sessionType === 'x11' || env.DISPLAY) return 'x11';
  return 'headless';
}

export function detectCompositor(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, displayServer: DisplayServer): string {
  if (platform === 'darwin') return 'Quartz / WindowServer';
  if (platform === 'win32') return 'DWM (Desktop Window Manager)';
  if (env.HYPRLAND_INSTANCE_SIGNATURE) return 'Hyprland';
  if (env.SWAYSOCK) return 'Sway';
  const desktop = (env.XDG_CURRENT_DESKTOP || env.DESKTOP_SESSION || '').toLowerCase();
  if (desktop.includes('kde') || desktop.includes('plasma')) return displayServer === 'wayland' ? 'KWin (KDE Plasma Wayland)' : 'KWin (KDE Plasma X11)';
  if (desktop.includes('gnome')) return displayServer === 'wayland' ? 'Mutter (GNOME Wayland)' : 'Mutter (GNOME X11)';
  if (desktop.includes('xfce')) return 'XFWM4 (XFCE)';
  if (desktop.includes('i3')) return 'i3';
  if (desktop.includes('cinnamon')) return 'Muffin (Cinnamon)';
  return env.XDG_CURRENT_DESKTOP || (displayServer === 'wayland' ? 'Wayland Compositor' : 'X11 Window Manager');
}

export function detectHostDiagnostics(ctx: DetectionContext = {}): HostDiagnostics {
  const platform = ctx.platform ?? process.platform;
  const env = ctx.env ?? process.env;
  const which = ctx.which ?? defaultWhich;
  const osReleaseText = ctx.osReleaseText ?? (platform === 'linux' ? readOsRelease() : '');

  const prettyName = parseOsReleaseField(osReleaseText, 'PRETTY_NAME');
  const id = parseOsReleaseField(osReleaseText, 'ID').toLowerCase();
  const idLike = parseOsReleaseField(osReleaseText, 'ID_LIKE').toLowerCase();
  const isGaruda = platform === 'linux' && (id.includes('garuda') || prettyName.toLowerCase().includes('garuda'));
  const isArchFamily = isGaruda || id.includes('arch') || idLike.includes('arch');

  let targetOs: OperatingSystem = 'linux';
  let distro = prettyName || 'Linux';
  if (platform === 'darwin') {
    targetOs = 'macos';
    distro = `macOS (${os.release()})`;
  } else if (platform === 'win32') {
    targetOs = 'windows';
    distro = `Windows (${os.release()})`;
  } else if (isGaruda) {
    targetOs = 'garuda';
    distro = prettyName || 'Garuda Linux (Arch)';
  }

  const displayServer = detectDisplayServer(platform, env);
  const compositor = detectCompositor(platform, env, displayServer);
  const capabilities: CapabilityCheck[] = [];
  const recommendedCommands: string[] = [];

  const checkBin = (name: string, cmd: string, detailOk: string, detailMissing: string, installHint?: string) => {
    const found = which(cmd);
    capabilities.push({
      name,
      available: Boolean(found),
      path: found,
      detail: found ? detailOk : detailMissing,
      installHint,
    });
    return Boolean(found);
  };

  if (platform === 'linux') {
    checkBin(
      'ffmpeg',
      'ffmpeg',
      'Video capture & encoding available',
      'Required for screen streaming fallback',
      isArchFamily ? 'sudo pacman -S --needed ffmpeg' : 'sudo apt install ffmpeg'
    );
    checkBin(
      'OpenSSH',
      'sshd',
      'Local SSH server binary found for dev tunneling',
      'Install openssh to expose terminal/port-forward via SSH',
      isArchFamily ? 'sudo pacman -S --needed openssh && sudo systemctl enable --now sshd' : 'sudo apt install openssh-server'
    );

    if (displayServer === 'wayland') {
      const hasPipewire = checkBin(
        'PipeWire',
        'pipewire',
        'Low-latency Wayland screen capture pipeline ready',
        'Missing PipeWire for Wayland capture',
        isArchFamily ? 'sudo pacman -S --needed pipewire wireplumber xdg-desktop-portal' : 'sudo apt install pipewire xdg-desktop-portal'
      );
      const hasYdotool = checkBin(
        'ydotool',
        'ydotool',
        'Kernel-level uinput injection ready for Wayland mouse/keys',
        'Install ydotool for unattended Wayland input control',
        isArchFamily ? 'sudo pacman -S --needed ydotool && systemctl --user enable --now ydotool.service' : 'sudo apt install ydotool'
      );
      const hasWlCopy = checkBin(
        'wl-clipboard',
        'wl-copy',
        'Wayland clipboard sync enabled',
        'Missing wl-copy / wl-paste',
        isArchFamily ? 'sudo pacman -S --needed wl-clipboard' : 'sudo apt install wl-clipboard'
      );
      if (compositor.includes('Hyprland') || compositor.includes('Sway')) {
        checkBin(
          'grim',
          'grim',
          'Fast wlroots screenshot capture ready',
          'Install grim for low-latency wlroots capture',
          isArchFamily ? 'sudo pacman -S --needed grim' : 'sudo apt install grim'
        );
      } else if (compositor.includes('KDE')) {
        checkBin(
          'spectacle',
          'spectacle',
          'KDE Plasma Wayland capture fallback ready',
          'Install spectacle for KDE capture fallback',
          isArchFamily ? 'sudo pacman -S --needed spectacle' : 'sudo apt install kde-spectacle'
        );
      }

      if (isArchFamily && (!hasPipewire || !hasYdotool || !hasWlCopy)) {
        recommendedCommands.push(
          'sudo pacman -S --needed pipewire wireplumber xdg-desktop-portal xdg-desktop-portal-kde ydotool wl-clipboard ffmpeg'
        );
      }
      if (!hasYdotool) {
        recommendedCommands.push('sudo usermod -aG input $USER && systemctl --user enable --now ydotool.service');
      }
    } else if (displayServer === 'x11') {
      const hasXdotool = checkBin(
        'xdotool',
        'xdotool',
        'X11 mouse/keyboard injection ready',
        'Missing xdotool for X11 input control',
        isArchFamily ? 'sudo pacman -S --needed xdotool' : 'sudo apt install xdotool'
      );
      const hasXclip = checkBin(
        'xclip',
        'xclip',
        'X11 clipboard sync enabled',
        'Missing xclip for clipboard sync',
        isArchFamily ? 'sudo pacman -S --needed xclip' : 'sudo apt install xclip'
      );
      if (isArchFamily && (!hasXdotool || !hasXclip)) {
        recommendedCommands.push('sudo pacman -S --needed xdotool xclip ffmpeg');
      }
    }
  } else if (platform === 'darwin') {
    checkBin('screencapture', 'screencapture', 'Native macOS screen capture ready', 'Missing screencapture');
    checkBin('ffmpeg', 'ffmpeg', 'VideoToolbox / FFmpeg encoding ready', 'Install via brew install ffmpeg', 'brew install ffmpeg');
    checkBin('pbcopy', 'pbcopy', 'macOS clipboard sync enabled', 'Missing pbcopy');
    checkBin('osascript', 'osascript', 'macOS input scripting available', 'Missing osascript');
    checkBin('cliclick', 'cliclick', 'Fast macOS mouse/key helper ready', 'Optional: install cliclick for faster mouse clicks', 'brew install cliclick');
  } else if (platform === 'win32') {
    checkBin('PowerShell', 'powershell', 'Windows automation & clipboard ready', 'Missing PowerShell');
    checkBin('ffmpeg', 'ffmpeg', 'Windows gdigrab / NVENC capture ready', 'Optional: winget install Gyan.FFmpeg', 'winget install Gyan.FFmpeg');
  }

  let hardwareEncoder: HostDiagnostics['hardwareEncoder'] = 'software';
  if (platform === 'darwin') {
    hardwareEncoder = 'videotoolbox';
  } else if (platform === 'linux') {
    if (which('nvidia-smi')) hardwareEncoder = 'nvenc';
    else if (fs.existsSync('/dev/dri/renderD128')) hardwareEncoder = 'vaapi';
  } else if (platform === 'win32') {
    hardwareEncoder = which('nvidia-smi') ? 'nvenc' : 'software';
  }

  const tokenSaved = displayServer === 'wayland' ? hasWaylandRestoreToken(ctx.configDir) : false;

  return {
    os: targetOs,
    distro,
    isGaruda,
    arch: process.arch,
    kernel: os.release(),
    displayServer,
    compositor,
    hostname: os.hostname(),
    username: os.userInfo().username,
    waylandRestoreTokenSaved: tokenSaved,
    hardwareEncoder,
    sshServerActive: Boolean(which('sshd')),
    capabilities,
    recommendedCommands,
    collectedAt: new Date().toISOString(),
  };
}
