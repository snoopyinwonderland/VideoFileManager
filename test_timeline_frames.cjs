'use strict';
// Exercise the real asynchronous preview code with a controlled decoder.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('web/timeline.js','utf8');
const declarations=source.match(/  const frameCache=new Map\(\);[^\n]+/)[0];
const preview=source.slice(source.indexOf('  async function framePreview(){'),source.indexOf('  function move(position,'));
function fixture(){
  const elements=Object.fromEntries(['tlAutoPreview','player','frameImage','monitorEmpty','absoluteTime','previewLabel'].map(id=>[id,{checked:true,paused:true,classList:{add(){},remove(){}}}]));
  const calls=[],waiting=[],timers=[];let automatic=false,blobSize=20;
  const context=vm.createContext({
    t:{position:0},state:{source:'fixture.ts'},Map,
    ready:()=>true,fps:()=>30,duration:()=>1000,
    $:id=>elements[id],timeString:String,say:()=>{},
    URL:{revokeObjectURL(){},createObjectURL:blob=>'frame:'+blob.time},
    setTimeout:fn=>{timers.push(fn);return fn;},clearTimeout:fn=>{const i=timers.indexOf(fn);if(i>=0)timers.splice(i,1);},
    api:async(url,payload)=>{
      calls.push(payload.time);
      if(automatic)return {size:blobSize,time:payload.time};
      return new Promise((resolve,reject)=>waiting.push({resolve,reject,time:payload.time}));
    }
  });
  vm.runInContext(declarations+'\nlet frameRevision=0,frameTimer;\n'+preview,context);
  return {
    context,calls,elements,waiting,timers,
    at:position=>{context.t.position=position;vm.runInContext('frameRevision++',context);return context.framePreview();},
    resolve:()=>{const next=waiting.shift();next.resolve({size:blobSize,time:next.time});},
    invalidate:()=>vm.runInContext('frameEpoch++;frameRevision++;framePending=false;frameCache.clear();frameCacheBytes=0;',context),
    automatic:size=>{automatic=true;blobSize=size;},
    manual:()=>{automatic=false;},
    read:expression=>vm.runInContext(expression,context)
  };
}
(async()=>{
  const f=fixture();
  const first=f.at(1);await f.at(2);await f.at(3);
  assert.deepEqual(f.calls,[1],'intermediate positions must not spawn parallel decoders');
  f.resolve();await first;
  assert.equal(f.elements.frameImage.src,'frame:1','completed frames must appear while movement continues');
  assert.equal(f.elements.absoluteTime.textContent,'1','the image label must show the decoded time, not the pending cursor');
  f.timers.shift()();
  assert.deepEqual(f.calls,[1,3],'only the latest pending position is extracted');
  f.resolve();await new Promise(setImmediate);
  assert.equal(f.elements.frameImage.src,'frame:3');
  await f.at(1);assert.deepEqual(f.calls,[1,3],'revisiting a decoded frame must use memory');
  assert.equal(f.elements.frameImage.src,'frame:1');
  const current=fixture();current.automatic(20);await current.at(9);current.manual();
  const late=current.at(10);await current.at(9);current.resolve();await late;
  assert.equal(current.elements.frameImage.src,'frame:9','an older extraction must not cover a newer cached position');
  f.automatic(20);
  for(let n=10;n<130;n++)await f.at(n);
  assert.equal(f.read('frameCache.size'),96,'entry count must stay bounded');
  const large=fixture();large.automatic(4*1024*1024);
  for(let n=0;n<5;n++)await large.at(n);
  assert.equal(large.read('frameCache.size'),3);
  assert.equal(large.read('frameCacheBytes'),12*1024*1024,'compressed preview memory must stay bounded');
  const changed=fixture();const old=changed.at(1);changed.invalidate();changed.context.state.source='other.ts';await changed.at(2);
  changed.resolve();await old;
  assert.equal(changed.read('frameCache.size'),0,'a previous source must not enter the new cache');
  assert.equal(changed.elements.frameImage.src,undefined);
  changed.timers.shift()();changed.resolve();await new Promise(setImmediate);
  assert.equal(changed.elements.frameImage.src,'frame:2');
  const playing=fixture();const pending=playing.at(1);playing.elements.player.paused=false;playing.resolve();await pending;
  assert.equal(playing.elements.frameImage.src,undefined,'late frames must not cover playback');
  const disabled=fixture();const unchecked=disabled.at(1);disabled.elements.tlAutoPreview.checked=false;disabled.resolve();await unchecked;
  assert.equal(disabled.elements.frameImage.src,undefined,'late frames must respect the preview checkbox');
  console.log('Frame preview cache, latest-position queue, and stale-result checks passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
