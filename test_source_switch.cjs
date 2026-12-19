'use strict';
// Exercise file switching and late HTTP responses without decoding large videos.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('web/app.js','utf8');
const loading=source.slice(source.indexOf('async function loadSource(){'),source.indexOf('async function playSegmentChunk('));
const naming=source.slice(source.indexOf('function updateExportFilename(){'),source.indexOf('function updateExportNumberHint(){'));
const time=source.slice(source.indexOf('function timeString('),source.indexOf('function parseTime('));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function fixture(){
  const ids=['sourcePath','player','frameImage','monitorEmpty','previewLoading','seekTime','absoluteTime','previewLabel','sourceInfo','sourceWarning','frameDuration','autoGuessPerson','exportFilename','exportFilenameHint','exportStartNumber','analysisStart','analysisEnd','paddingBeforeFrames','paddingAfterFrames','outputPath'];
  const elements=Object.fromEntries(ids.map(id=>{
    const classes=new Set(),attrs={};
    return [id,{value:'',textContent:'',checked:false,disabled:false,paused:true,loads:0,
      classList:{add:c=>classes.add(c),remove:c=>classes.delete(c),contains:c=>classes.has(c),toggle(c,yes){if(yes)classes.add(c);else classes.delete(c);}},
      getAttribute:k=>attrs[k]??null,removeAttribute:k=>{delete attrs[k];},
      get src(){return attrs.src;},set src(v){attrs.src=v;},
      pause(){this.paused=true;},load(){this.loads++;this.currentTime=0;},attrs}];
  }));
  const old='C:/A.ts',next='C:/B.ts',info={duration:100,bytes:10000,width:1920,height:1080,fps:30,warning:''};
  const state={source:old,info:{...info},segments:[],analysisId:'old-review',job:null,summaryJob:null,
    pendingReview:null,previewStart:70,previewPath:old,previewUrl:'/media/old.mp4',frameUrl:'blob:old',
    exportNameSupported:true,exportNamePath:old,exportNameKey:old+'|old-review',personNeedsChoice:true};
  elements.sourcePath.value=next;elements.player.src='/media/old.mp4';elements.frameImage.src='blob:old';
  elements.seekTime.value='00:01:10.000';elements.absoluteTime.textContent='00:01:10.000';
  elements.exportFilename.value='A custom';elements.exportStartNumber.value='8';
  elements.paddingBeforeFrames.value='7';elements.paddingAfterFrames.value='28';elements.outputPath.value='W:/TV';
  const revoked=[],clears=[],metadata=new Map([[old,info],[next,{...info,duration:10,bytes:1000}]]);
  const context=vm.createContext({state,console,URLSearchParams,Number,Math,Boolean,Map,
    URL:{revokeObjectURL:url=>revoked.push(url)},
    $:id=>{assert.ok(elements[id],id);return elements[id];},
    localStorage:{getItem:()=>null},localReviewDraft:()=>null,busy:()=>false,size:String,
    exportFilenamePrefix:()=>elements.exportFilename.value.trim(),exportStartNumber:()=>Number(elements.exportStartNumber.value),
    flushDrafts:async()=>{},clearTimeout(){},updatePaddingHint(){},applyRangePreset(){},
    clearResults(undo){clears.push(undo);state.segments=[];state.analysisId=null;state.pendingReview=null;state.summaryJob=null;},
    resetAnalysisDefaults(){elements.analysisStart.value='00:00:00.000';elements.analysisEnd.value=String(state.info.duration);},
    updateButtons(){context.updateExportFilename();},
    requireSource(){assert.equal(elements.sourcePath.value,state.source);assert.ok(state.info);},
    guessTargetPerson:async()=>{},guessStatus(){},
    api:async route=>{const path=new URLSearchParams(route.split('?')[1]).get('path');return {...metadata.get(path)};}
  });
  vm.runInContext(time+naming+loading,context);
  return {context,state,elements,revoked,clears,old,next,metadata};
}
(async()=>{
  const f=fixture();await f.context.loadSource();
  assert.equal(f.state.source,f.next);assert.equal(f.state.info.duration,10);
  assert.equal(f.elements.player.getAttribute('src'),null,'the previous video must be detached and reloaded');
  assert.equal(f.elements.player.loads,1);assert.equal(f.elements.frameImage.getAttribute('src'),null);
  assert.equal(f.state.previewPath,null);assert.equal(f.state.previewUrl,null);assert.equal(f.state.previewStart,0);
  assert.equal(f.elements.seekTime.value,'00:00:00.000');assert.equal(f.elements.absoluteTime.textContent,'00:00:00.000');
  assert.deepEqual(f.revoked,['blob:old']);assert.equal(f.elements.monitorEmpty.classList.contains('hidden'),false);
  assert.equal(f.elements.exportFilename.value,'B');assert.equal(f.elements.exportStartNumber.value,1);
  assert.equal(f.elements.paddingBeforeFrames.value,'7');assert.equal(f.elements.paddingAfterFrames.value,'28');
  assert.equal(f.elements.outputPath.value,'W:/TV','saved preferences must survive a new file');
  assert.equal(f.state.personNeedsChoice,false);

  const same=fixture();same.elements.sourcePath.value=same.old;same.state.segments=[{start:5,end:8,selected:true}];
  await same.context.loadSource();
  assert.equal(same.clears.length,0,'reloading the same file must preserve an existing edit');
  assert.equal(same.elements.exportFilename.value,'A custom');assert.equal(same.state.segments.length,1);
  const empty=fixture();empty.elements.sourcePath.value=empty.old;await empty.context.loadSource();
  assert.equal(empty.elements.seekTime.value,'00:00:00.000','an empty editing session must restart at the beginning');

  const race=fixture(),first=deferred(),last=deferred();let count=0;
  race.context.api=async()=>++count===1?first.promise:last.promise;
  const before=race.context.loadSource();await new Promise(setImmediate);
  const after=race.context.loadSource();await new Promise(setImmediate);
  last.resolve({...race.metadata.get(race.next),duration:20});await after;
  first.resolve({...race.metadata.get(race.next),duration:80});await before;
  assert.equal(race.state.info.duration,20,'a late response for the same path must not replace the newest load');

  const late=fixture(),preview=deferred();late.elements.sourcePath.value=late.old;
  late.context.api=async(route)=>route==='/api/preview'?preview.promise:{...late.metadata.get(late.next)};
  const oldPreview=late.context.showPreview(70,20);late.elements.sourcePath.value=late.next;
  await late.context.loadSource();preview.resolve({start:70,url:'/media/late-A.mp4'});
  assert.equal(await oldPreview,false);assert.equal(late.elements.player.getAttribute('src'),null);
  assert.equal(late.elements.seekTime.value,'00:00:00.000');

  const failed=fixture(),lateError=deferred();failed.elements.sourcePath.value=failed.old;
  failed.context.api=async(route)=>route==='/api/preview'?lateError.promise:{...failed.metadata.get(failed.next)};
  const abandoned=failed.context.showPreview(70,20);failed.elements.sourcePath.value=failed.next;
  await failed.context.loadSource();lateError.reject(Error('old decoder failed'));
  assert.equal(await abandoned,false,'a previous source error must not leak into the new editing session');
  console.log('Source switching, preview reset, saved preferences, and stale-response checks passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
