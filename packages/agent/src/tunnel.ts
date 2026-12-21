import net from 'node:net';

export class TunnelManager {
  private readonly sockets = new Map<string, net.Socket>();

  open(
    tunnelId: string,
    remoteHost: string,
    remotePort: number,
    onOpened: (ok: boolean, error?: string) => void,
    onData: (dataBase64: string) => void,
    onClose: (reason?: string) => void
  ): void {
    const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);
    if (!allowedHosts.has(remoteHost)) {
      onOpened(false, 'For safety, reverse tunnels only connect to localhost on the host machine.');
      return;
    }
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      onOpened(false, 'Invalid port number');
      return;
    }

    const socket = net.connect({ host: remoteHost, port: remotePort });
    this.sockets.set(tunnelId, socket);

    socket.once('connect', () => {
      onOpened(true);
    });
    socket.on('data', (chunk: Buffer) => {
      onData(chunk.toString('base64'));
    });
    socket.once('error', (err) => {
      this.sockets.delete(tunnelId);
      onOpened(false, err.message);
      onClose(err.message);
    });
    socket.once('close', () => {
      this.sockets.delete(tunnelId);
      onClose('remote socket closed');
    });
  }

  write(tunnelId: string, dataBase64: string): void {
    const socket = this.sockets.get(tunnelId);
    if (!socket || socket.destroyed) return;
    socket.write(Buffer.from(dataBase64, 'base64'));
  }

  close(tunnelId: string): void {
    const socket = this.sockets.get(tunnelId);
    if (!socket) return;
    socket.destroy();
    this.sockets.delete(tunnelId);
  }

  closeAll(): void {
    for (const id of Array.from(this.sockets.keys())) {
      this.close(id);
    }
  }
}
