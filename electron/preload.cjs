"use strict";
/*
 * Minimal, sandboxed preload: window controls and one remembered-username
 * operation. There is no key parameter, arbitrary ciphertext decryption,
 * password bridge, Node/fs/shell access or other general-purpose IPC surface.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("edmsShell", {
  minimize: () => ipcRenderer.send("win:minimize"),
  maximizeToggle: () => ipcRenderer.send("win:maximize-toggle"),
  close: () => ipcRenderer.send("win:close"),
  isMaximized: () => ipcRenderer.invoke("win:is-maximized"),
  getState: () => ipcRenderer.invoke("win:state"),
  onStateChange: (cb) => {
    const listener = (_e, state) => cb(state);
    ipcRenderer.on("window:state", listener);
    return () => ipcRenderer.removeListener("window:state", listener);
  },
});

/*
 * safeStorage protects the fixed username record at rest. It is not an XSS
 * boundary for plaintext secrets, so the renderer can never request a password
 * or choose another key to decrypt. Main-process IPC independently enforces the
 * exact EDMS main-frame origin, fixed record and size limits.
 */
contextBridge.exposeInMainWorld("edmsSecure", {
  setUsername: (value) => ipcRenderer.invoke("secure:username:set", value),
  getUsername: () => ipcRenderer.invoke("secure:username:get"),
  deleteUsername: () => ipcRenderer.invoke("secure:username:delete"),
});
