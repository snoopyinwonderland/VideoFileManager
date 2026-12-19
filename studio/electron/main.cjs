const {app,BrowserWindow,WebContentsView,ipcMain,dialog,Menu}=require('electron');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {handleReloadKey}=require('./tool-actions.cjs');
const {ToolSelection}=require('./tool-selection.cjs');

const root=path.resolve(__dirname,'..');
const cutterRoot=path.dirname(root);
const node=String(process.env.STUDIO_NODE||process.execPath);
const ffmpeg=String(process.env.STUDIO_FFMPEG_BIN||[path.dirname(require('ffmpeg-static')),path.dirname(require('ffprobe-static').path)].join(path.delimiter));
const definitions={
  cutter:{port:8767,label:'영상 편집',command:path.join(cutterRoot,'.venv','Scripts','python.exe'),args:['-X','utf8',path.join(root,'server_boot.py')],cwd:root},
  dates:{port:3110,label:'생성·수정 시각',command:node,args:['server/index.js'],cwd:path.join(root,'tools','dates')},
  multi:{port:3112,label:'Multi File Editor',command:node,args:['server/index.js'],cwd:path.join(root,'tools','multi-editor')},
  capture:{port:3010,label:'스크린샷',command:node,args:['server/index.js'],cwd:path.join(root,'tools','capture')}
};
if(process.env.STUDIO_TEST_MODE==='1')for(const def of Object.values(definitions))def.port+=100;
const baseURL=tool=>`http://127.0.0.1:${definitions[tool].port}`;
const studioData=process.env.STUDIO_DATA||path.join(root,'data',...(process.env.STUDIO_TEST_MODE==='1'?['qa','desktop-state']:[]));
const views=new Map(),children=new Map(),starting=new Map(),pending=new Map(),ready=new Set(),failedViews=new Set();
const accepted=new Map();
let win,active,closing=false,shuttingDown=false;
fs.mkdirSync(path.join(root,'data','logs'),{recursive:true});
app.setName('뉴스 편집 작업실');
app.setPath('userData',path.join(root,'data',process.env.STUDIO_TEST_MODE==='1'?'desktop-test-profile':'desktop-profile-v1'));
if(!app.requestSingleInstanceLock())app.quit();
else{
  app.on('second-instance',()=>{win?.restore();win?.show();win?.focus();});
  app.whenReady().then(create).catch(async error=>{
    fs.writeFileSync(path.join(root,'data','desktop-error.txt'),error.stack||error.message);
    if(process.env.STUDIO_TEST_MODE!=='1')dialog.showErrorBox('작업실 실행 오류',error.message);
    await stop().catch(()=>{});app.exit(1);
  });
}

function status(message){win?.webContents.send('studio:status',message);}
function reloadCurrentTool(ignoreCache=false){
  const view=views.get(active);if(!view)return;
  if(ignoreCache)view.webContents.reloadIgnoringCache();else view.webContents.reload();
  status(`${definitions[active].label} 화면을 새로고침했습니다. 진행 중인 작업은 계속됩니다.`);
}
function reloadKeys(event,input){handleReloadKey(event,input,reloadCurrentTool);}
function bounds(){if(!win||!active)return;const [width,height]=win.getContentSize();views.get(active)?.setBounds({x:0,y:108,width,height:Math.max(100,height-108)});}
async function health(tool){try{const r=await fetch(`${baseURL(tool)}/api/health`,{signal:AbortSignal.timeout(tool==='capture'?6000:1500)});return r.ok?await r.json():null;}catch{return null;}}
async function availablePort(preferred){
  const net=require('node:net');
  const check=port=>new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(port,'127.0.0.1',()=>{const result=server.address().port;server.close(()=>resolve(result));});});
  try{return await check(preferred);}catch(error){if(error.code!=='EADDRINUSE')throw error;return check(0);}
}
function validHealth(tool,value){return tool==='cutter'?value?.application==='tv-cutter'&&value?.studio===true:value?.studioTool===tool&&value?.ok===true;}
async function ensure(tool){
  if(starting.has(tool))return starting.get(tool);
  const promise=(async()=>{
    const exists=await health(tool);
    if(validHealth(tool,exists))return;
    const def=definitions[tool];
    def.port=await availablePort(def.port);
    status(`${def.label} 준비 중…`);
    const log=fs.openSync(path.join(root,'data','logs',`${tool}.log`),'a');
    const child=spawn(def.command,def.args,{cwd:def.cwd,windowsHide:true,stdio:['ignore',log,log],env:{...process.env,...(def.command===process.execPath?{ELECTRON_RUN_AS_NODE:'1'}:{}),NODE_ENV:'production',PORT:String(def.port),TV_STUDIO_PORT:String(def.port),STUDIO_DATA:studioData,TV_STUDIO_DATA:studioData,HOST:'127.0.0.1',Path:ffmpeg+path.delimiter+(process.env.Path||process.env.PATH||'')}});
    fs.closeSync(log);children.set(tool,child);
    try{require('node:os').setPriority(child.pid,require('node:os').constants.priority.PRIORITY_BELOW_NORMAL);}catch{}
    child.on('error',error=>status(`${def.label}: ${error.message}`));
    child.on('exit',()=>{if(!shuttingDown&&child.exitCode===0){status(`${def.label} 서버가 종료됐습니다. 탭을 누르면 다시 연결합니다.`);}});
    for(let i=0;i<65;i++){
      if(child.exitCode!==null)throw new Error(`${def.label} 실행 오류. studio/data/logs/${tool}.log를 확인하세요.`);
      if(validHealth(tool,await health(tool)))return;
      await new Promise(r=>setTimeout(r,250));
    }
    throw new Error(`${def.label} 시작 시간이 초과됐습니다.`);
  })();
  starting.set(tool,promise);
  try{await promise;}finally{starting.delete(tool);}
}
async function loadTool(tool){
  if(!definitions[tool])throw new Error('지원하지 않는 작업입니다.');
  await ensure(tool);
  if(!views.has(tool)||views.get(tool).webContents.isDestroyed()){
    const view=new WebContentsView({webPreferences:{preload:path.join(__dirname,'module-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
    const base=baseURL(tool);
    view.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    view.webContents.on('before-input-event',reloadKeys);
    view.webContents.on('did-start-loading',()=>ready.delete(tool));
    view.webContents.on('did-fail-load',(_event,code)=>{if(code!==-3)failedViews.add(tool);});
    view.webContents.on('will-navigate',(event,url)=>{if(new URL(url).origin!==base)event.preventDefault();});
    views.set(tool,view);
    try{await view.webContents.loadURL(base);failedViews.delete(tool);}catch(error){views.delete(tool);ready.delete(tool);view.webContents.close();throw error;}
    view.webContents.on('render-process-gone',()=>{views.delete(tool);ready.delete(tool);status(`${definitions[tool].label} 탭을 다시 눌러 연결해 주세요.`);});
  }
  else if(failedViews.has(tool)){await views.get(tool).webContents.loadURL(baseURL(tool));failedViews.delete(tool);}
  return views.get(tool);
}
const selection=new ToolSelection(loadTool,(tool,view)=>{
  if(active&&views.has(active))win.contentView.removeChildView(views.get(active));
  active=tool;win.contentView.addChildView(view);bounds();status(`${definitions[tool].label} · 이 PC에서 처리합니다`);deliver(tool);
  view.webContents.focus();
});
const select=tool=>selection.select(tool);
function deliver(tool){const paths=pending.get(tool);if(paths&&ready.has(tool)){views.get(tool).webContents.send('studio:files',paths);pending.delete(tool);}}
function shellOnly(event){if(event.sender.id!==win?.webContents.id)throw new Error('작업실 메뉴에서 실행하세요.');}
ipcMain.handle('studio:select',async(event,tool)=>{shellOnly(event);return select(tool);});
ipcMain.handle('studio:choose',async event=>{shellOnly(event);const result=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections'],filters:[{name:'영상과 이미지',extensions:['ts','mp4','mkv','mpg','mpeg','m2ts','jpg','jpeg','png']},{name:'모든 파일',extensions:['*']}]});return result.canceled?[]:result.filePaths;});
ipcMain.handle('studio:exports',async event=>{
  shellOnly(event);await ensure('cutter');const state=await (await fetch(`${baseURL('cutter')}/api/state`)).json();
  const job=state.jobs.filter(j=>j.kind==='export'&&j.status==='complete').sort((a,b)=>(b.completed||0)-(a.completed||0))[0];
  if(!job)throw new Error('먼저 편집 화면에서 영상 저장을 완료하세요.');
  const paths=(job.files||[]).map(f=>f.path).filter(p=>fs.existsSync(p));
  if(!paths.length)throw new Error('저장한 영상 파일의 현재 위치를 확인해 주세요.');
  status(`${paths.length}개 저장 영상을 가져왔습니다. 다음 작업을 선택하세요.`);return paths;
});
ipcMain.handle('studio:send',async(event,tool,paths)=>{
  shellOnly(event);if(!definitions[tool]||!Array.isArray(paths)||!paths.length||paths.length>(['dates','multi'].includes(tool)?500:100))throw new Error('전달할 파일 개수를 확인하세요.');
  for(const file of paths)if(typeof file!=='string'||!path.isAbsolute(file)||!fs.statSync(file).isFile())throw new Error('파일 위치를 확인하세요.');
  pending.set(tool,paths);const result=await select(tool);deliver(tool);return result;
});
ipcMain.on('studio:ready',event=>{for(const [tool,view] of views)if(view.webContents.id===event.sender.id){ready.add(tool);deliver(tool);}});
ipcMain.on('studio:accepted',(event,count)=>{for(const [tool,view] of views)if(view.webContents.id===event.sender.id){accepted.set(tool,count);status(count?`${count}개 파일 연결 완료 · ${definitions[tool].label}`:'파일 연결 상태를 확인해 주세요.');}});

async function stop(){
  shuttingDown=true;
  if(children.has('cutter')){
    const state=await fetch(`${baseURL('cutter')}/api/state`,{signal:AbortSignal.timeout(30000)}).then(r=>r.json()).catch(()=>null);
    if(state)await fetch(`${baseURL('cutter')}/api/shutdown`,{method:'POST',headers:{'Content-Type':'application/json','X-Local-Token':state.token},body:'{}'}).catch(()=>{});
    for(let i=0;i<60&&await health('cutter');i++)await new Promise(r=>setTimeout(r,250));
    if(await health('cutter')){shuttingDown=false;throw new Error('중간 저장이 진행 중입니다. 잠시 후 다시 종료해 주세요.');}
  }
  for(const [tool,child] of children)if(tool!=='cutter'&&child.exitCode===null)child.kill();
}
async function create(){
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {role:'fileMenu'},{role:'editMenu'},{label:'보기',submenu:[
      {label:'현재 화면 새로고침',accelerator:'CmdOrCtrl+R',click:()=>reloadCurrentTool()},
      {label:'현재 화면 다시 불러오기',accelerator:'CmdOrCtrl+Shift+R',click:()=>reloadCurrentTool(true)},
      {type:'separator'},{role:'resetZoom'},{role:'zoomIn'},{role:'zoomOut'},
      {type:'separator'},{role:'togglefullscreen'}
    ]},{role:'windowMenu'}
  ]));
  win=new BrowserWindow({title:'뉴스 편집 작업실',width:1500,height:1000,minWidth:1180,minHeight:740,show:process.env.STUDIO_TEST_MODE!=='1',backgroundColor:'#f3f7f4',webPreferences:{preload:path.join(__dirname,'shell-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('before-input-event',reloadKeys);
  win.webContents.on('will-navigate',(event,url)=>{if(url!==require('node:url').pathToFileURL(path.join(root,'shell.html')).href)event.preventDefault();});
  win.on('resize',bounds);
  win.on('focus',()=>views.get(active)?.webContents.focus());
  await win.loadFile(path.join(root,'shell.html'));
  await select('cutter');
  if(process.env.STUDIO_TEST_MODE!=='1'){
    win.show();win.focus();
    fs.writeFileSync(path.join(root,'data','desktop-ready.json'),JSON.stringify({pid:process.pid,visible:win.isVisible(),title:win.getTitle(),port:definitions.cutter.port,started:new Date().toISOString()},null,2));
  }
  win.on('close',async event=>{
    if(closing)return;event.preventDefault();
    const cap=views.has('capture')?await health('capture'):null;
    const date=views.has('dates')?await health('dates'):null;
    const multi=views.has('multi')?await health('multi'):null;
    if(cap?.activeJobs||date?.activeMutations||multi?.activeMutations){await dialog.showMessageBox(win,{message:'진행 중인 추출·날짜 변경을 마친 뒤 종료해 주세요.',buttons:['작업 계속']});win.minimize();return;}
    try{await stop();closing=true;for(const view of views.values())view.webContents.close();win.close();}catch(error){dialog.showErrorBox('작업 보관 중',error.message);}
  });
  if(process.env.STUDIO_TEST_MODE==='1'){
    await select('dates');await select('multi');await select('capture');
    for(let i=0;i<100&&ready.size<4;i++)await new Promise(r=>setTimeout(r,100));
    if(ready.size!==4)throw new Error('모든 작업 화면이 준비되지 않았습니다.');
    const qa=path.join(root,'data','qa','desktop-'+Date.now());fs.mkdirSync(qa,{recursive:true});
    const fixture=path.join(qa,'synthetic.mp4');
    await new Promise((resolve,reject)=>{const child=spawn(require('ffmpeg-static'),['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=green:s=320x180:r=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','2','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',fixture],{windowsHide:true});child.on('error',reject);child.on('exit',code=>code?reject(new Error('QA fixture failed')):resolve());});
    for(const tool of ['dates','multi','capture']){
      pending.set(tool,[fixture]);deliver(tool);
      for(let i=0;i<100&&!accepted.get(tool);i++)await new Promise(r=>setTimeout(r,100));
      if(accepted.get(tool)!==1)throw new Error(`${tool} 파일 연결 실패`);
    }
    const rapid=await Promise.all(['multi','dates','capture','cutter','multi'].map(select));
    if(active!=='multi'||rapid.at(-1)!=='multi')throw new Error('빠른 탭 전환 실패');
    const presetCount=await views.get('multi').webContents.executeJavaScript("document.querySelectorAll('[role=tab]').length");
    if(presetCount!==8)throw new Error('기본 시간표 탭 누락: '+presetCount);
    const dateFiles=['one.tmp','two.tmp'].map(name=>path.join(qa,name));dateFiles.forEach(file=>fs.writeFileSync(file,'test'));
    const datesResponse=await fetch(`${baseURL('dates')}/api/files/dates`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({filePaths:dateFiles,createdAt:'2000-01-01T10:10:04.000',modifiedAt:'2000-01-01T10:10:04.100',autoIncrement:true,intervalMs:100})});
    const datesResult=await datesResponse.json();
    if(!datesResponse.ok||datesResult.files[0].createdAt!=='2000-01-01T10:10:04.000'||datesResult.files[1].createdAt!=='2000-01-01T10:10:04.100')throw new Error('밀리초 날짜 변경 검증 실패');
    const multiResponse=await fetch(`${baseURL('multi')}/api/files/timeline`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({files:dateFiles.map((filePath,i)=>({filePath,createdAt:`2001-01-01T10:10:04.${i?'200':'000'}`,modifiedAt:`2001-01-01T10:10:04.${i?'200':'000'}`}))})});
    if(!multiResponse.ok)throw new Error('시간표 파일 날짜 변경 실패');
    const captureResponse=await fetch(`${baseURL('capture')}/api/jobs/start`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({inputPaths:[fixture],outputPath:path.join(qa,'captures'),fps:3,quality:80,outputWidth:960,prefixCapture:true,folderMode:'new',outputPathMode:'exact',excludeExact:'',excludePattern:''})});
    let captureResult=await captureResponse.json();if(!captureResponse.ok)throw new Error(captureResult.error);
    for(let i=0;i<200&&['queued','running'].includes(captureResult.status);i++){
      await new Promise(r=>setTimeout(r,200));captureResult=await (await fetch(`${baseURL('capture')}/api/jobs/${captureResult.id}`)).json();
    }
    if(captureResult.status!=='done'||captureResult.createdCount<1)throw new Error('실제 스크린샷 추출 실패: '+captureResult.status+' '+captureResult.error);
    fs.writeFileSync(path.join(root,'data','desktop-smoke.json'),JSON.stringify({tools:[...views.keys()],ready:[...ready],handoff:Object.fromEntries(accepted),date_milliseconds:true,multi_timeline:true,presetCount,rapid_switch:true,captured_frames:captureResult.createdCount,qa,ports:Object.fromEntries(Object.entries(definitions).map(([k,v])=>[k,v.port]))},null,2));
    await stop();closing=true;for(const view of views.values())view.webContents.close();win.close();
  }
}
app.on('window-all-closed',()=>app.quit());
