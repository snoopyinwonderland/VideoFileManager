const {contextBridge,ipcRenderer,webUtils}=require('electron');
contextBridge.exposeInMainWorld('desktopFiles',{
  getPathForFile:file=>webUtils.getPathForFile(file),
  onFiles:callback=>{
    const listener=async(_event,paths)=>{
      try{const accepted=await callback(paths);ipcRenderer.send('studio:accepted',accepted===true?paths.length:0);}
      catch{ipcRenderer.send('studio:accepted',0);}
    };
    ipcRenderer.on('studio:files',listener);
    ipcRenderer.send('studio:ready');
    return ()=>ipcRenderer.removeListener('studio:files',listener);
  }
});
