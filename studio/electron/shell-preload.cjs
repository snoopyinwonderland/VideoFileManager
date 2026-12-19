const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('studio',{
  select:tool=>ipcRenderer.invoke('studio:select',tool),
  choose:()=>ipcRenderer.invoke('studio:choose'),
  exports:()=>ipcRenderer.invoke('studio:exports'),
  send:(tool,paths)=>ipcRenderer.invoke('studio:send',tool,paths),
  onStatus:callback=>ipcRenderer.on('studio:status',(_event,message)=>callback(message))
});
