import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('warpdeckDesktop', {
  isDesktop: true,
  platform: process.platform,
  getDiagnostics: () => ipcRenderer.invoke('warpdeck:diagnostics'),
  getDesktopSources: () => ipcRenderer.invoke('warpdeck:desktop-sources'),
  startLocalAgent: (opts: { relayUrl?: string; deviceName?: string; passphrase?: string }) =>
    ipcRenderer.invoke('warpdeck:start-agent', opts),
  stopLocalAgent: () => ipcRenderer.invoke('warpdeck:stop-agent'),
});
