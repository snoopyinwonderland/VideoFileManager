let selected=[],selectionRevision=0;
const status=document.getElementById('status');
function showFiles(paths){selected=paths;document.getElementById('files').textContent=paths.length?`${paths.length}개 · ${paths.map(p=>p.split(/[\\/]/).pop()).join(', ')}`:'선택한 파일 없음';document.querySelectorAll('[data-send]').forEach(b=>b.disabled=!paths.length);}
window.studio.onStatus(message=>status.textContent=message);
function markActive(tool){document.querySelectorAll('[data-tool]').forEach(b=>b.classList.toggle('active',b.dataset.tool===tool));}
async function selectTool(tool,send=false){
  const revision=++selectionRevision;status.textContent='화면 준비 중…';
  try{const result=await(send?window.studio.send(tool,selected):window.studio.select(tool));if(revision===selectionRevision&&result)markActive(result);}
  catch(error){if(revision===selectionRevision)status.textContent=error.message;}
}
document.querySelectorAll('[data-tool]').forEach(button=>button.onclick=()=>selectTool(button.dataset.tool));
document.getElementById('choose').onclick=async()=>{try{showFiles(await window.studio.choose());}catch(e){status.textContent=e.message;}};
document.getElementById('exports').onclick=async()=>{try{showFiles(await window.studio.exports());}catch(e){status.textContent=e.message;}};
document.querySelectorAll('[data-send]').forEach(button=>button.onclick=()=>selectTool(button.dataset.send,true));
