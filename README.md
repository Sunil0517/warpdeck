# WarpDeck

Fast, auto-reconnecting cross-platform remote desktop and SSH dev-tunnel app built for **macOS, Windows, Linux, and Garuda Linux (both Wayland and X11)**.

Designed for developers working from home on a powerful office PC behind locked-down office networks—and ready to self-host so anyone else can use it too.

## Why WarpDeck?

- **Built for Garuda Linux (Wayland & X11):** Auto-detects `wayland` vs `x11`, compositor (`KWin`, `Hyprland`, `Sway`, `XFCE`, `GNOME`), `PipeWire`, `ydotool`/`xdotool`, `wl-clipboard`/`xclip`, and hardware encoders (`VA-API`, `NVENC`, `VideoToolbox`).
- **Stops constant disconnects:** Persistent outbound WebSocket agent with jittered exponential backoff, **90-second relay grace period**, resume tokens, and saved Wayland portal restore-token support.
- **Works behind office NAT/firewalls:** No inbound router port forwarding needed. The host dials *out* to your relay (or reverse SSH tunnel) over a single encrypted channel.
- **End-to-End Encrypted (E2EE):** Real `X25519` ECDH key exchange + `HKDF-SHA256` + `AES-256-GCM` payload encryption between both browsers (`crypto.subtle`) and native agents (`node:crypto`). The relay server cannot read your screen, terminal, files, or tunnels.
- **Developer-first workspace:** Desktop view (`Crisp Text` / `Balanced` / `Low Bandwidth` presets + **Mac ⌘ ↔ Linux Ctrl** key mapping), persistent interactive remote shell, SHA-256-verified file transfer, clipboard sync, and localhost TCP/SSH port tunneling.

## Architecture

```
warpdeck/
├── packages/shared/       # Protocol types, E2EE (X25519 + AES-256-GCM), ReconnectController, Cmd↔Ctrl keymap
├── relay-server/          # Self-hostable WebSocket signaling, zero-knowledge E2EE relay & Web UI host (Docker)
├── packages/agent/        # Cross-platform outbound daemon (Garuda Wayland/X11, Linux, macOS, Windows)
├── apps/web/              # React + TypeScript + Vite controller & diagnostics dashboard
├── apps/desktop/          # Electron wrapper (native PipeWire WebRTC flags, system tray, DMG/EXE/AppImage)
└── packaging/             # Garuda Arch PKGBUILD, systemd --user unit, macOS LaunchAgent, Windows PS1
```

## Quick Start (Local)

```bash
npm install
npm run build
npm test
```

### 1. Start the Relay Server (+ Web UI)
```bash
npm run start:relay
# Open http://127.0.0.1:8787
```

### 2. Start a Host Agent (on Garuda, Linux, macOS, or Windows)
```bash
node packages/agent/dist/cli.js \
  --relay ws://127.0.0.1:8787/ws \
  --name "Garuda Office PC" \
  --unattended-pass "CHANGE_ME_STRONG_SECRET"
```

Run diagnostics on any machine:
```bash
node packages/agent/dist/cli.js --diagnostics
```

## Self-Hosting for Others (Docker)

```bash
docker compose up -d --build
```
Point users to `wss://your-domain.com/ws` (or open `https://your-domain.com` directly in a browser).

## Platform Packaging

- **Garuda Linux / Arch:** `bash packaging/linux/install-garuda.sh` or build `packaging/garuda/PKGBUILD` with `makepkg -si`.
- **Linux Desktop (.AppImage / .deb):** `npm run dist:linux -w @warpdeck/desktop`
- **macOS (.dmg / LaunchAgent):** `npm run dist:mac -w @warpdeck/desktop` and `packaging/macos/com.warpdeck.agent.plist`
- **Windows (.exe / PowerShell):** `npm run dist:win -w @warpdeck/desktop` and `packaging/windows/install-windows.ps1`

## Security Notes

- Device identity keys (`Ed25519`) and unattended passphrases (`scrypt` hashed) are stored locally in your OS config folder with mode `0600`.
- Session encryption uses fresh ephemeral `X25519` keys per session and `AES-256-GCM` authenticated encryption.
- Reverse TCP port forwards are restricted to `127.0.0.1`/`localhost` on the host machine by default.

## License

MIT
