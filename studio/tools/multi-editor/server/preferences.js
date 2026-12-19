import fs from 'node:fs';
import path from 'node:path';

export function validatePreferences(value) {
  if(!Array.isArray(value?.schedules)||!value.schedules.length||value.schedules.length>64)throw new Error('시간표 개수를 확인하세요.');
  const ids=new Set();
  const schedules=value.schedules.map(s=>{
    if(typeof s.id!=='string'||!s.id||s.id.length>100||ids.has(s.id)||typeof s.name!=='string'||!s.name.trim()||s.name.length>200||!Array.isArray(s.slots)||s.slots.length>2000)throw new Error('시간표 형식을 확인하세요.');
    ids.add(s.id);
    for(const t of s.slots)if(typeof t!=='string'||(t!==''&&!/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(t)))throw new Error('시간표 시각을 확인하세요.');
    return {id:s.id,name:s.name,slots:s.slots};
  });
  return {schedules,activeId:ids.has(value.activeId)?value.activeId:schedules[0].id,selectedDate:/^\d{4}-\d{2}-\d{2}$/.test(value.selectedDate)?value.selectedDate:undefined,updatedAt:Number(value.updatedAt)||Date.now()};
}
export function loadPreferences(file) {
  for(const candidate of [file,file+'.bak']){
    if(!fs.existsSync(candidate))continue;
    try{return validatePreferences(JSON.parse(fs.readFileSync(candidate,'utf8')));}catch{}
  }
  if(fs.existsSync(file))throw new Error('시간표 저장 파일을 읽지 못했습니다. 파일을 확인한 뒤 다시 여세요.');
  return null;
}
export function savePreferences(file,value) {
  const next=validatePreferences(value);fs.mkdirSync(path.dirname(file),{recursive:true});
  const temporary=file+'.tmp';const fd=fs.openSync(temporary,'w');
  try{fs.writeFileSync(fd,JSON.stringify(next,null,2));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  if(fs.existsSync(file))fs.copyFileSync(file,file+'.bak');
  fs.renameSync(temporary,file);return next;
}
