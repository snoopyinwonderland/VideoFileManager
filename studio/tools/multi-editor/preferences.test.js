import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadPreferences,savePreferences,validatePreferences} from './server/preferences.js';
const defaults=JSON.parse(fs.readFileSync(new URL('./src/default-schedules.json',import.meta.url),'utf8'));
test('all eight saved timetable sets are included without missing slots',()=>{
  assert.deepEqual(defaults.map(s=>s.slots.length),[60,32,37,42,45,95,82,86]);
  const state=validatePreferences({schedules:defaults,activeId:defaults[0].id});
  assert.equal(state.schedules.length,8);
});
test('schedule changes survive restart and recover from the previous save',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'video-manager-preferences-'));
  try{
    const file=path.join(root,'preferences.json');assert.equal(loadPreferences(file),null);
    savePreferences(file,{schedules:defaults,activeId:defaults[0].id});
    const next=structuredClone(defaults);next[0].slots[0]='06:10:04.123';
    savePreferences(file,{schedules:next,activeId:next[2].id});
    assert.equal(loadPreferences(file).schedules[0].slots[0],'06:10:04.123');
    assert.equal(loadPreferences(file).activeId,next[2].id);
    fs.writeFileSync(file,'incomplete');assert.equal(loadPreferences(file).schedules[0].slots[0],defaults[0].slots[0]);
    assert.throws(()=>validatePreferences({schedules:[{...defaults[0],slots:['25:00:00.000']}]}));
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
