#!/usr/bin/env bash
set -euo pipefail

echo "================================================="
echo "  WarpDeck Installer for Garuda / Arch Linux"
echo "================================================="

SESSION_TYPE="${XDG_SESSION_TYPE:-unknown}"
if [[ -n "${WAYLAND_DISPLAY:-}" ]]; then
  SESSION_TYPE="wayland"
elif [[ -z "${XDG_SESSION_TYPE:-}" && -n "${DISPLAY:-}" ]]; then
  SESSION_TYPE="x11"
fi

echo "Detected session type: ${SESSION_TYPE}"
echo "Detected desktop     : ${XDG_CURRENT_DESKTOP:-unknown}"

BASE_PKGS=(nodejs npm ffmpeg openssh)
if [[ "${SESSION_TYPE}" == "wayland" ]]; then
  EXTRA_PKGS=(pipewire wireplumber xdg-desktop-portal ydotool wl-clipboard)
  if [[ "${XDG_CURRENT_DESKTOP:-}" == *KDE* || "${XDG_CURRENT_DESKTOP:-}" == *plasma* ]]; then
    EXTRA_PKGS+=(xdg-desktop-portal-kde spectacle)
  elif [[ -n "${HYPRLAND_INSTANCE_SIGNATURE:-}" || -n "${SWAYSOCK:-}" ]]; then
    EXTRA_PKGS+=(xdg-desktop-portal-hyprland grim)
  fi
else
  EXTRA_PKGS=(xdotool xclip)
fi

if command -v pacman >/dev/null 2>&1; then
  echo "Installing required packages with pacman..."
  sudo pacman -S --needed "${BASE_PKGS[@]}" "${EXTRA_PKGS[@]}"
else
  echo "pacman not found — install equivalent packages for your distro: ${BASE_PKGS[*]} ${EXTRA_PKGS[*]}"
fi

if [[ "${SESSION_TYPE}" == "wayland" ]]; then
  echo "Configuring /dev/uinput and enabling ydotool user service for unattended Wayland control..."
  sudo usermod -aG input "$USER" || true
  if [[ ! -f /etc/udev/rules.d/80-uinput.rules ]]; then
    echo 'KERNEL=="uinput", GROUP="input", MODE="0660", OPTIONS+="static_node=uinput"' | sudo tee /etc/udev/rules.d/80-uinput.rules >/dev/null
    sudo udevadm control --reload-rules || true
    sudo udevadm trigger || true
  fi
  systemctl --user daemon-reload || true
  systemctl --user enable --now ydotool.service || true
fi

echo "Enabling OpenSSH server for dev port tunneling..."
sudo systemctl enable --now sshd || true

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$HOME/.config/systemd/user"
cp "${SCRIPT_DIR}/warpdeck-agent.service" "$HOME/.config/systemd/user/warpdeck-agent.service"
systemctl --user daemon-reload

echo ""
echo "Done! Next steps:"
echo "  1. Create ~/.config/warpdeck/env with:"
echo "       WARPDECK_RELAY_URL=wss://your-relay-domain/ws"
echo "       WARPDECK_DEVICE_NAME=Garuda-Office-PC"
echo "       WARPDECK_UNATTENDED_PASS=your-strong-passphrase"
echo "  2. Run: systemctl --user enable --now warpdeck-agent.service"
echo "  3. Log out and back in once so the 'input' group takes effect (Wayland)."
