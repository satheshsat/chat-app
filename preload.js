const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wifiChat', {
  getLocalAddresses: () => ipcRenderer.invoke('net:getLocalAddresses'),
  serverStart: (port) => ipcRenderer.invoke('server:start', port),
  serverStop: () => ipcRenderer.invoke('server:stop'),
  clientConnect: (host, port) => ipcRenderer.invoke('client:connect', { host, port }),
  clientDisconnect: () => ipcRenderer.invoke('client:disconnect'),
  sendLine: (payload) => ipcRenderer.invoke('chat:sendLine', payload),
  onChatLine: (fn) => {
    const handler = (_e, line) => fn(line);
    ipcRenderer.on('chat:line', handler);
    return () => ipcRenderer.removeListener('chat:line', handler);
  },
  onStatus: (fn) => {
    const handler = (_e, msg) => fn(msg);
    ipcRenderer.on('chat:status', handler);
    return () => ipcRenderer.removeListener('chat:status', handler);
  }
});
