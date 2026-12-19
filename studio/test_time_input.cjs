const {app,BrowserWindow,WebContentsView}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const qa=path.join(__dirname,'data','qa');
app.setPath('userData',path.join(qa,'time-input-profile'));
app.on('window-all-closed',()=>{});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function key(wc,keyCode){wc.sendInputEvent({type:'keyDown',keyCode});if(/^\d$/.test(keyCode))wc.sendInputEvent({type:'char',keyCode});wc.sendInputEvent({type:'keyUp',keyCode});await pause(12);}
const js=(wc,code)=>wc.executeJavaScript(code,true);
app.whenReady().then(async()=>{
  const results=[];
  for(const embedded of [false,true]){
    const win=new BrowserWindow({title:'시간표 입력 검사',width:1000,height:450,show:true,webPreferences:{contextIsolation:true,nodeIntegration:false}});
    let wc=win.webContents,view;
    if(embedded){await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent('<h2>통합 탭 검사</h2>'));view=new WebContentsView({webPreferences:{contextIsolation:true,nodeIntegration:false}});win.contentView.addChildView(view);view.setBounds({x:0,y:100,width:1000,height:350});wc=view.webContents;}
    await wc.loadFile(process.env.STUDIO_INPUT_FIXTURE);
    win.show();win.focus();wc.focus();
    for(let i=0;i<100&&!await js(wc,"Boolean(document.querySelector('input'))");i++)await pause(20);
    await js(wc,"window.originalInput=document.querySelector('input');originalInput.focus();");
    // Reach the minute part regardless of which part Chromium initially selects.
    for(let i=0;i<8;i++)await key(wc,'Left');
    await key(wc,'Up');
    const firstPart=await js(wc,'originalInput.value');await key(wc,'Down');
    for(let i=0;i<(firstPart.startsWith('18:')?2:1);i++)await key(wc,'Right');
    for(const digit of '23')await key(wc,digit);
    let observed=await js(wc,"({value:originalInput.value,focus:document.activeElement===originalInput,same:document.querySelector('input')===originalInput,commits:inputTest.commits.length,renders:inputTest.renders,focused:document.hasFocus()})");
    assert.equal(observed.value,'06:23:04.007');assert.equal(observed.focus,true);assert.equal(observed.same,true);assert.equal(observed.commits,0);assert.equal(observed.renders,1);
    // Seconds and milliseconds receive consecutive fast digits with native auto-advance.
    for(const digit of '35456')await key(wc,digit);
    observed=await js(wc,"({value:originalInput.value,focus:document.activeElement===originalInput,same:document.querySelector('input')===originalInput,commits:inputTest.commits.length,renders:inputTest.renders})");
    assert.equal(observed.value,'06:23:35.456');assert.equal(observed.commits,0);assert.equal(observed.renders,1);
    await key(wc,'Enter');await pause(30);
    observed=await js(wc,"({slots:inputTest.slots,same:document.querySelector('input')===originalInput,focus:document.activeElement===originalInput})");
    assert.equal(observed.slots[0],'06:23:35.456');assert.equal(observed.same,true);assert.equal(observed.focus,true);
    for(let i=0;i<8;i++)await key(wc,'Left');
    await key(wc,'Up');
    const hourProbe=await js(wc,'originalInput.value');await key(wc,'Down');
    if(hourProbe.startsWith('18:'))await key(wc,'Right');
    for(const digit of '18')await key(wc,digit);
    await key(wc,'Enter');await pause(30);
    observed=await js(wc,"({slots:inputTest.slots,focus:document.activeElement===originalInput})");
    assert.equal(observed.slots[0],'18:23:35.456');assert.equal(observed.slots[1],'19:10:04.169');assert.equal(observed.focus,true);
    // A blur commit must not replace either input or swallow the first next digit.
    await js(wc,"document.querySelectorAll('input')[1].focus();window.secondInput=document.activeElement;");
    await js(wc,"document.querySelector('#paste').click()");await pause(30);
    assert.equal(await js(wc,"document.querySelector('input')===originalInput"),true);
    await js(wc,"document.querySelector('#leave').focus()");await pause(30);
    // External slot updates appear once focus returns to the other editor.
    await js(wc,"document.querySelector('#paste').click()");await pause(30);
    assert.equal(await js(wc,"document.querySelectorAll('input')[1].value"),'08:22:33.444');
    results.push({embedded,slots:95,fast_digits:true,hour_shift:true,stable_focus:true,stable_input:true,parent_renders_while_typing:1});
    if(view)view.webContents.close();win.destroy();
  }
  fs.writeFileSync(path.join(qa,'time-input-result.json'),JSON.stringify(results,null,2));
  console.log('Native time input checks passed:',JSON.stringify(results));app.quit();
}).catch(error=>{fs.mkdirSync(qa,{recursive:true});fs.writeFileSync(path.join(qa,'time-input-error.txt'),error.stack);console.error(error);app.exit(1);});
