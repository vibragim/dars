import { contextBridge, ipcRenderer } from 'electron';
import type { Bridge } from './api';

const bridge: Bridge = {
  call: (name, ...args) => ipcRenderer.invoke('call', name, args),
  onStatus: (listener) => {
    ipcRenderer.on('status', (_event, status) => listener(status));
  },
};
contextBridge.exposeInMainWorld('installer', bridge);
