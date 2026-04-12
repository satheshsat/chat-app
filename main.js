const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const os = require('os');
const netNode = require('net');

/** @type {BrowserWindow | null} */
let win = null;
/** @type {import('net').Server | null} */
let tcpServer = null;
/** @type {Map<string, import('net').Socket>} */
const serverClients = new Map();
/** @type {import('net').Socket | null} */
let clientSocket = null;

function getLocalIPv4s() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const addr of ifaces[name] || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        out.push({ name, address: addr.address });
      }
    }
  }
  return out;
}

function sendStatus(text) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('chat:status', text);
  }
}

function broadcastLine(lineStr) {
  if (win && !win.isDestroyed()) {
    win.webContents.send('chat:line', lineStr);
  }
}

function attachLineReader(socket, onLine) {
  let buf = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) onLine(line);
    }
  });
}

function stopServer() {
  for (const s of serverClients.values()) {
    try {
      s.destroy();
    } catch (_) {}
  }
  serverClients.clear();
  if (tcpServer) {
    try {
      tcpServer.close();
    } catch (_) {}
    tcpServer = null;
  }
}

function stopClient() {
  if (clientSocket) {
    try {
      clientSocket.destroy();
    } catch (_) {}
    clientSocket = null;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 920,
    height: 640,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile('index.html');
}

app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'media') {
      return callback(true);
    }
    callback(false);
  });
  createWindow();
});

app.on('window-all-closed', () => {
  stopServer();
  stopClient();
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.handle('net:getLocalAddresses', () => getLocalIPv4s());

ipcMain.handle('server:start', (_e, port) => {
  const p = Number(port) || 37500;
  if (p < 1024 || p > 65535) {
    return { ok: false, error: 'Port must be between 1024 and 65535.' };
  }
  stopClient();
  stopServer();
  return new Promise((resolve) => {
    tcpServer = netNode.createServer((socket) => {
      const id = `${socket.remoteAddress}:${socket.remotePort}`;
      serverClients.set(id, socket);
      sendStatus(`Peer connected: ${id} (${serverClients.size} connected)`);
      attachLineReader(socket, (line) => {
        for (const s of serverClients.values()) {
          try {
            s.write(line + '\n');
          } catch (_) {}
        }
        broadcastLine(line);
      });
      socket.on('close', () => {
        serverClients.delete(id);
        sendStatus(`Peer left: ${id} (${serverClients.size} connected)`);
      });
      socket.on('error', () => {});
    });
    tcpServer.once('error', (err) => {
      tcpServer = null;
      sendStatus(`Server error: ${err.message}`);
      resolve({ ok: false, error: err.message });
    });
    tcpServer.listen(p, '0.0.0.0', () => {
      const addrs = getLocalIPv4s();
      sendStatus(`Hosting on port ${p}. Share your IP with others on the same Wi‑Fi.`);
      resolve({ ok: true, port: p, addresses: addrs });
    });
  });
});

ipcMain.handle('server:stop', () => {
  stopServer();
  sendStatus('Server stopped.');
  return { ok: true };
});

ipcMain.handle('client:connect', (_e, { host, port }) => {
  const h = String(host || '').trim();
  const p = Number(port) || 37500;
  if (!h) return { ok: false, error: 'Host IP is required.' };
  stopServer();
  stopClient();
  return new Promise((resolve) => {
    const socket = netNode.createConnection({ host: h, port: p }, () => {
      clientSocket = socket;
      sendStatus(`Connected to ${h}:${p}`);
      attachLineReader(socket, (line) => broadcastLine(line));
      socket.on('close', () => {
        clientSocket = null;
        sendStatus('Disconnected from server.');
      });
      socket.on('error', (err) => {
        sendStatus(`Connection error: ${err.message}`);
      });
      resolve({ ok: true });
    });
    socket.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });
  });
});

ipcMain.handle('client:disconnect', () => {
  stopClient();
  sendStatus('Disconnected.');
  return { ok: true };
});

ipcMain.handle('chat:sendLine', (_e, payload) => {
  const line = typeof payload === 'string' ? payload : JSON.stringify(payload);
  if (!line) return { ok: false, error: 'Empty message.' };

  if (tcpServer) {
    for (const s of serverClients.values()) {
      try {
        s.write(line + '\n');
      } catch (_) {}
    }
    broadcastLine(line);
    return { ok: true };
  }
  if (clientSocket && !clientSocket.destroyed) {
    try {
      clientSocket.write(line + '\n');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }
  return { ok: false, error: 'Not connected. Start hosting or join a host.' };
});
