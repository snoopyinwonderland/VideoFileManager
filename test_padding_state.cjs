'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('web/app.js','utf8');
const rules=source.split('// BEGIN PADDING PREFERENCES')[1].split('// END PADDING PREFERENCES')[0];
const storage=new Map();
const fields={paddingBeforeFrames:{value:3},paddingAfterFrames:{value:15}};
let disk={padding_before_frames:3,padding_after_frames:15},fail=false,calls=0,acknowledge=true;
function reload(){
  const scope={state:{token:'test',paddingPreferencesSupported:true},
    $:id=>fields[id],updatePaddingHint(){},setTimeout(){return 1;},clearTimeout(){},
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key)},
    paddingValues(){const value={padding_before_frames:Number(fields.paddingBeforeFrames.value),padding_after_frames:Number(fields.paddingAfterFrames.value)};
      if(!Object.values(value).every(n=>Number.isInteger(n)&&n>=0&&n<=120)||Object.values(fields).some(f=>f.value===''))throw Error('Invalid padding');return value;},
    async api(path,value){assert.equal(path,'/api/ui-settings');calls++;if(fail)throw Error('Offline');if(!acknowledge)return {output:'unchanged'};disk={...value};return disk;}};
  vm.createContext(scope);vm.runInContext(rules,scope);return scope;
}
const values=()=>[Number(fields.paddingBeforeFrames.value),Number(fields.paddingAfterFrames.value)];
(async()=>{
  let app=reload();app.restorePaddingPreferences(disk);assert.deepEqual(values(),[3,15]);
  fields.paddingBeforeFrames.value=7;fields.paddingAfterFrames.value=21;app.paddingEdited();
  // Refresh before the debounce fires: the pending browser copy must beat stale disk values.
  app=reload();app.restorePaddingPreferences(disk);assert.deepEqual(values(),[7,21]);await app.flushPaddingPreferences();
  assert.deepEqual(disk,{padding_before_frames:7,padding_after_frames:21});
  assert.equal(storage.has('tv-cutter-padding-pending'),false);
  fields.paddingBeforeFrames.value=0;fields.paddingAfterFrames.value=120;app.paddingEdited();await app.flushPaddingPreferences();
  app=reload();app.restorePaddingPreferences(disk);assert.deepEqual(values(),[0,120],'Later edits replace both saved defaults');
  fields.paddingBeforeFrames.value='';app.paddingEdited();await app.flushPaddingPreferences();
  app=reload();app.restorePaddingPreferences(disk);assert.deepEqual(values(),[0,120],'An incomplete edit cannot erase the last valid value');
  fail=true;fields.paddingBeforeFrames.value=5;fields.paddingAfterFrames.value=17;app.paddingEdited();await app.flushPaddingPreferences();
  app=reload();app.restorePaddingPreferences(disk);assert.deepEqual(values(),[5,17]);await app.flushPaddingPreferences();
  fail=false;await app.flushPaddingPreferences();assert.deepEqual(disk,{padding_before_frames:5,padding_after_frames:17},'Offline edits survive a reload and sync after reconnection');
  storage.clear();app=reload();app.restorePaddingPreferences(disk);assert.deepEqual(values(),[5,17],'A fresh browser recovers the preferences from disk');
  app.state.paddingPreferencesSupported=false;fields.paddingBeforeFrames.value=9;fields.paddingAfterFrames.value=24;app.paddingEdited();
  const beforeUpgradeCalls=calls;await app.flushPaddingPreferences();assert.equal(calls,beforeUpgradeCalls,'An older running server must not receive unsupported settings updates');
  app=reload();app.state.paddingPreferencesSupported=false;app.restorePaddingPreferences();assert.deepEqual(values(),[9,24]);
  app.state.paddingPreferencesSupported=true;app.restorePaddingPreferences(disk);await app.flushPaddingPreferences();
  assert.deepEqual(disk,{padding_before_frames:9,padding_after_frames:24},'Preferences entered during an active job sync when the server is upgraded');
  storage.set('tv-cutter-padding',JSON.stringify({padding_before_frames:7,padding_after_frames:28}));
  app=reload();app.restorePaddingPreferences({padding_before_frames:3,padding_after_frames:15},false);
  assert.deepEqual(values(),[7,28],'Unsaved server defaults cannot replace a remembered browser value');await app.flushPaddingPreferences();
  assert.deepEqual(disk,{padding_before_frames:7,padding_after_frames:28});
  acknowledge=false;fields.paddingBeforeFrames.value=8;fields.paddingAfterFrames.value=29;app.paddingEdited();await app.flushPaddingPreferences();
  assert.equal(storage.has('tv-cutter-padding-pending'),true,'A success response without the saved values must not discard the pending setting');
  acknowledge=true;await app.flushPaddingPreferences();assert.deepEqual(disk,{padding_before_frames:8,padding_after_frames:29});
  assert.ok(calls>=4);console.log('Padding preference persistence checks passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
