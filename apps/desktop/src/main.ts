import { app, BrowserWindow, desktopCapturer, ipcMain, Menu, Tray } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WarpDeckAgent, detectHostDiagnostics, loadOrCreateConfig } from '@warpdeck/agent';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Enable native PipeWire screen capture on Garuda / Linux Wayland!
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let localAgent: WarpDeckAgent | null = null;

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 920,
    minHeight: 620,
    backgroundColor: '#07090d',
    title: 'WarpDeck',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const devUrl = process.env.WARPDECK_UI_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    const packagedWebIndex = path.join(process.resourcesPath, 'web', 'index.html');
    const localWebIndex = path.resolve(__dirname, '../../web/dist/index.html');
    void mainWindow.loadFile(app.isPackaged ? packagedWebIndex : localWebIndex);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function setupIpc(): void {
  ipcMain.handle('warpdeck:diagnostics', () => detectHostDiagnostics());
  ipcMain.handle('warpdeck:desktop-sources', async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
    return sources.map((s) => ({ id: s.id, name: s.name }));
  });
  ipcMain.handle('warpdeck:start-agent', (_evt, opts: { relayUrl?: string; deviceName?: string; passphrase?: string }) => {
    localAgent?.stop();
    const config = loadOrCreateConfig({
      relayUrl: opts.relayUrl,
      deviceName: opts.deviceName,
      unattendedPassphrase: opts.passphrase,
    });
    localAgent = new WarpDeckAgent({ config });
    localAgent.start();
    return {
      deviceId: config.deviceId,
      deviceName: config.deviceName,
      pairingCode: config.pairingCode,
      unattendedEnabled: config.unattendedEnabled,
    };
  });
  ipcMain.handle('warpdeck:stop-agent', () => {
    localAgent?.stop();
    localAgent = null;
    return { ok: true };
  });
}

app.whenReady().then(() => {
  setupIpc();
  createWindow();

  try {
    tray = new Tray(path.resolve(__dirname, '../../web/dist/favicon.ico'));
    tray.setToolTip('WarpDeck — Remote Desktop & Dev Tunnel');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open WarpDeck', click: () => mainWindow?.show() },
        { type: 'separator' },
        { label: 'Quit', click: () => app.quit() },
      ])
    );
  } catch {
    // Tray icon optional during headless/dev launches
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    localAgent?.stop();
    app.quit();
  }
});
