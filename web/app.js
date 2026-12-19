'use strict';
const $=id=>document.getElementById(id);
const state={token:'',people:[],profiles:[],thresholds:{},person:'나나',info:null,source:'',segments:[],job:null,poll:null,previewStart:0,boundary:null,faceIndex:null,browseTarget:'source',browseParent:null};
const exportNameLabel=document.createElement('label');exportNameLabel.className='field-stack';
exportNameLabel.innerHTML='저장 파일명 · 번호와 확장자는 자동<input id="exportFilename" aria-label="저장 파일명" maxlength="160" disabled><span id="exportFilenameHint" class="hint" role="status"></span>';
$('exportStartNumber').closest('label').before(exportNameLabel);
const joinedButton=document.createElement('button');joinedButton.id='browseJoined';joinedButton.className='quiet';joinedButton.textContent='여러 파일 이어붙이기';$('browseSource').after(joinedButton);
const multipleMode=document.createElement('label');multipleMode.className='field-stack';multipleMode.innerHTML='여러 파일 처리 방식<select id="queueAddMode" aria-label="여러 파일 처리 방식"><option value="separate">각각 따로 탐색 · 대기열</option><option value="joined">하나로 이어서 편집 · 연결 순서 확인</option></select>';
$('queuePanel').querySelector('.queue-options').before(multipleMode);
const browseMode=document.createElement('select');browseMode.id='queueBrowseMode';browseMode.setAttribute('aria-label','선택 영상 처리 방식');browseMode.innerHTML=$('queueAddMode').innerHTML;$('queueAddSelected').before(browseMode);
const joinDialog=document.createElement('dialog');joinDialog.id='joinDialog';
joinDialog.innerHTML='<div class="dialog-head"><h2>여러 파일을 하나로 이어서 편집</h2><button id="joinCancel" class="quiet">취소</button></div><p class="hint">위에서 아래 순서로 연결합니다. 처음에는 파일명의 숫자 순서로 정렬합니다. ↑·↓로 순서를 바꿀 수 있습니다. 0바이트 파일은 제외합니다.</p><div id="joinFiles" style="max-height:340px;overflow:auto"></div><p id="joinStatus" role="status"></p><button id="joinOpen" class="primary">이 순서로 연결해서 열기</button>';
document.body.append(joinDialog);
function renderJoinFiles(){
  $('joinFiles').innerHTML=(state.joinPaths||[]).map((path,i)=>`<div class="join-file-row"><b>${i+1}</b><span title="${esc(path)}">${esc(path.split(/[\\/]/).pop())}</span><button data-join-up="${i}" aria-label="${i+1}번 파일 위로" ${!i?'disabled':''}>↑</button><button data-join-down="${i}" aria-label="${i+1}번 파일 아래로" ${i===state.joinPaths.length-1?'disabled':''}>↓</button><button data-join-remove="${i}" aria-label="${i+1}번 파일 제외">제외</button></div>`).join('');
  for(const [attribute,delta] of [['up',-1],['down',1],['remove',0]])$('joinFiles').querySelectorAll(`[data-join-${attribute}]`).forEach(button=>button.onclick=()=>{
    if(state.joining)return;const index=Number(button.getAttribute('data-join-'+attribute));
    if(!delta)state.joinPaths.splice(index,1);else [state.joinPaths[index],state.joinPaths[index+delta]]=[state.joinPaths[index+delta],state.joinPaths[index]];
    renderJoinFiles();
  });
  $('joinOpen').disabled=Boolean(state.joining)||state.joinPaths.length<2;
}
function openJoinDialog(paths){
  if(busy()||state.restoringReview)throw Error('진행 중인 작업을 마친 뒤 연결하세요.');
  if(!state.joinedSourceSupported)throw Error('연결 기능을 사용하려면 업데이트한 서버에서 화면을 새로고침하세요.');
  if(paths.length<2)throw Error('연결할 영상 2개 이상을 선택하세요.');
  state.joinPaths=[...paths].sort((a,b)=>a.replace(/\.[^./\\]+$/,'').localeCompare(b.replace(/\.[^./\\]+$/,''),'ko',{numeric:true}));renderJoinFiles();
  $('joinStatus').textContent='원본은 다시 복사하거나 압축하지 않고 연결 목록으로 엽니다.';joinDialog.showModal();
}
$('joinCancel').onclick=()=>{if(!state.joining)joinDialog.close();};
joinDialog.addEventListener('cancel',event=>{if(state.joining)event.preventDefault();});
$('joinOpen').onclick=async()=>{
  if(state.joining)return;state.joining=true;renderJoinFiles();updateButtons();$('joinCancel').disabled=true;
  $('joinStatus').textContent='파일 규격과 길이를 확인하고 있습니다…';
  try{
    await flushDrafts();
    const result=await api('/api/join',{paths:state.joinPaths});
    $('sourcePath').value=result.path;state.joining=false;await loadSource();
    joinDialog.close();toast(`${result.info.parts.length}개 파일을 하나의 타임라인으로 열었습니다.${result.ignored_empty.length?` 빈 파일 ${result.ignored_empty.length}개는 제외했습니다.`:''}`);
  }catch(error){$('joinStatus').textContent=error.message;}
  finally{state.joining=false;$('joinCancel').disabled=false;renderJoinFiles();updateButtons();}
};
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>Number(n).toLocaleString('ko-KR');
function timeString(seconds){seconds=Math.max(0,Number(seconds)||0);const ms=Math.round(seconds*1000);return `${String(Math.floor(ms/3600000)).padStart(2,'0')}:${String(Math.floor(ms/60000)%60).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}.${String(ms%1000).padStart(3,'0')}`;}
function parseTime(value){const parts=String(value).trim().split(':');if(parts.length>3||parts.some(x=>!/^\d+(\.\d+)?$/.test(x)))throw new Error('시간은 00:01:23.456 또는 초 단위 숫자로 입력하세요.');const n=parts.reduce((a,v)=>a*60+Number(v),0);if(!Number.isFinite(n)||n<0)throw new Error('시간을 확인하세요.');return n;}
function size(bytes){return bytes>=1e9?`${(bytes/1e9).toFixed(2)} GB`:`${(bytes/1e6).toFixed(1)} MB`;}
function toast(message,error=false){$('toast').textContent=message;$('toast').classList.remove('hidden');$('toast').classList.toggle('error',error);clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>$('toast').classList.add('hidden'),error?11000:5000);}
async function api(path,data,options={}){
  const {binary=false,...fetchOptions}=options;
  const opt={...fetchOptions,headers:{'X-Local-Token':state.token}};
  if(data!==undefined){opt.method='POST';opt.headers['Content-Type']='application/json';opt.body=JSON.stringify(data);if(opt.keepalive&&new TextEncoder().encode(opt.body).length>60000)opt.keepalive=false;}
  let response=await fetch(path,opt);
  // A rejected token is checked before any action. Only that rejection is safe to retry.
  if(response.status===403&&path!=='/api/state'){
    const fresh=await fetch('/api/state');
    if(fresh.ok){state.token=(await fresh.json()).token;opt.headers['X-Local-Token']=state.token;response=await fetch(path,opt);}
  }
  if(response.ok&&binary)return response.blob();
  const result=await response.json();if(!response.ok)throw new Error(result.error||'요청 실패');return result;
}
function requireSource(){
  if(state.pendingReview||state.restoringReview||!state.info||!state.source||$('sourcePath').value.trim()!==state.source)throw new Error('영상 파일을 먼저 선택하고 불러오세요.');
}
function action(id,fn){$(id).addEventListener('click',async()=>{const button=$(id);button.disabled=true;try{await fn();}catch(e){if($('browseDialog').open)browseError(e);else if($('referenceDialog').open)referenceError(e);else if($('startPickerDialog').open)pickerStatus(e.message,true);else toast(e.message,true);}finally{button.disabled=false;updateButtons();updateReferenceControls();updatePickerControls();updateBrowseControls();}});}
function profile(){return state.profiles.find(p=>p.name===state.person);}
function queueProcessing(){return Boolean(state.queue?.active||(state.queue?.running&&state.queue.items.some(x=>(!state.queueExplicitSupported||x.requested)&&['waiting','paused','launching','guessing','running'].includes(x.status))));}
function busy(){return state.job?.status==='running'||queueProcessing();}
function renderPerformance(limits){
  if(!limits)return;
  if((limits.revision||0)<(state.resourceLimits?.revision||0))return;
  state.resourceLimits=limits;
  if(!state.policyChanging)$('performanceMode').value=limits.mode||'background';
  $('performanceMode').disabled=Boolean(state.policyChanging)||!state.performanceSupported;
  $('resourceHint').textContent=limits.mode==='fast'
    ?'Fast: CPU 사용 범위 제한을 풀고 병렬 처리를 늘립니다. 다른 프로그램의 반응이 느려질 수 있습니다.'
    :`다른 작업 우선: ${limits.logical_cpus}개 논리 CPU 중 최대 ${limits.cpu_limit}개에서 낮은 우선순위로 실행합니다. 처리 시간은 길어질 수 있습니다.`;
  if(limits.pending_worker_settings)$('resourceHint').textContent+=' CPU 범위·우선순위는 바로 적용됐으며, 영상 처리의 병렬 설정은 다음 단계부터 반영됩니다.';
}
$('performanceMode').onchange=async()=>{
  const mode=$('performanceMode').value;
  state.policyChanging=true;$('performanceMode').disabled=true;
  try{
    const limits=await api('/api/performance',{mode});
    state.policyChanging=false;renderPerformance(limits);
    toast(mode==='fast'?'Fast로 전환했습니다.':'다른 작업 우선으로 전환했습니다.');
  }catch(e){state.policyChanging=false;renderPerformance(state.resourceLimits);toast(e.message,true);}
};
function analysisRange(){
  if(!state.info)throw new Error('원본을 먼저 불러오세요.');
  const start=parseTime($('analysisStart').value),end=parseTime($('analysisEnd').value);
  if(start>=state.info.duration||end>state.info.duration+.0005)throw new Error('시작·끝 위치는 원본 영상 길이 안에서 지정하세요.');
  if(end-start<2)throw new Error('끝 위치는 시작보다 최소 2초 뒤여야 합니다.');
  return {start,end:Math.min(end,state.info.duration)};
}
function updateRangeHint(){
  if(!state.info&&$('analysisDuration').value==='0'&&!$('analysisEnd').value){
    $('analysisStartHint').textContent='기본: 원본 처음부터 끝까지 탐색합니다. 영상을 불러오면 끝 위치를 표시합니다.';
    $('analysisStartHint').classList.remove('error');return;
  }
  try{
    const r=analysisRange();
    $('analysisStartHint').textContent=`${timeString(r.start)} ~ ${timeString(r.end)} · ${timeString(r.end-r.start)} 동안 탐색합니다.`;
    $('analysisStartHint').classList.remove('error');
  }catch(e){$('analysisStartHint').textContent=e.message;$('analysisStartHint').classList.add('error');}
}
function applyRangePreset(){
  if($('analysisDuration').value!=='custom'&&state.info){
    try{
      const start=parseTime($('analysisStart').value),length=Number($('analysisDuration').value);
      $('analysisEnd').value=timeString(length?Math.min(state.info.duration,start+length):state.info.duration);
    }catch{}
  }
  updateRangeHint();
}
function noteCompletedPerson(job){
  if(job.status!=='complete'||!['analysis','export'].includes(job.kind))return;
  const name=job.person||job.payload.person;
  if(!name)return;
  state.recentPeople=state.recentPeople||{};
  state.recentPeople[name]=Math.max(state.recentPeople[name]||0,job.completed||job.created||0);
}
let outputSaveTimer=null,outputSaving=null,outputPending=null;
function outputFolderEdited(){
  outputPending=$('outputPath').value.trim();
  try{localStorage.setItem('tv-cutter-output-pending',outputPending);}catch{}
  $('outputSaveStatus').textContent='저장 중…';
  clearTimeout(outputSaveTimer);outputSaveTimer=setTimeout(flushOutputFolder,650);
}
async function flushOutputFolder(){
  clearTimeout(outputSaveTimer);
  if(outputSaving)return outputSaving;
  outputSaving=(async()=>{
    while(outputPending!==null){
      const value=outputPending;outputPending=null;
      try{
        const saved=await api('/api/ui-settings',{output:value});
        if(outputPending===null&&$('outputPath').value.trim()===value){
          $('outputSaveStatus').textContent='✓ 저장 폴더를 기억했습니다.';$('outputSaveStatus').classList.remove('error');
          try{localStorage.removeItem('tv-cutter-output-pending');}catch{}
        }
        state.savedOutput=saved.output;
      }catch(e){
        if(outputPending===null){$('outputSaveStatus').textContent=e.message;$('outputSaveStatus').classList.add('error');}
      }
    }
  })();
  try{await outputSaving;}finally{outputSaving=null;}
}
function paddingValues(){
  const result={};
  for(const [id,key,label] of [['paddingBeforeFrames','padding_before_frames','앞 여유'],['paddingAfterFrames','padding_after_frames','뒤 여유']]){
    const input=$(id),value=Number(input.value);
    if(input.value.trim()===''||!Number.isInteger(value)||value<0||value>120)throw new Error(`${label}는 0~120 사이의 정수 프레임으로 입력하세요.`);
    result[key]=value;
  }
  return result;
}
function updatePaddingHint(){
  try{
    const p=paddingValues(),fps=state.info?.fps;
    $('paddingHint').textContent=(fps?`앞 ${(p.padding_before_frames/fps).toFixed(2)}초 · 뒤 ${(p.padding_after_frames/fps).toFixed(2)}초 (${fps.toFixed(2)} fps).`:'앞·뒤 여유를 각각 지정합니다.')+' 마지막 입력값을 기억하며, 다음 자동 탐색부터 적용됩니다.';
    $('paddingHint').classList.remove('error');
  }catch(e){$('paddingHint').textContent=e.message;$('paddingHint').classList.add('error');}
}
function resetAnalysisDefaults(){
  $('analysisStart').value='00:00:00';$('analysisDuration').value='0';
  $('analysisEnd').value=state.info?timeString(state.info.duration):'';
  updatePaddingHint();updateRangeHint();
}
// BEGIN PADDING PREFERENCES
let paddingSaveTimer=null,paddingSaving=null,paddingPending=null;
function paddingStatus(message,error=false){
  const label=$('paddingSaveStatus');if(!label)return;
  label.textContent=message;label.classList.toggle('error',error);
}
function validPaddingPreferences(value){
  return value&&['padding_before_frames','padding_after_frames'].every(key=>Number.isInteger(value[key])&&value[key]>=0&&value[key]<=120);
}
function cachedPadding(key){try{const value=JSON.parse(localStorage.getItem(key));return validPaddingPreferences(value)?value:null;}catch{return null;}}
function restorePaddingPreferences(saved,savedOnDisk=true){
  paddingPending=paddingPending||cachedPadding('tv-cutter-padding-pending');
  const cached=cachedPadding('tv-cutter-padding');
  const value=paddingPending||(savedOnDisk&&validPaddingPreferences(saved)?saved:null)||cached||(validPaddingPreferences(saved)?saved:null)||{padding_before_frames:3,padding_after_frames:15};
  $('paddingBeforeFrames').value=value.padding_before_frames;$('paddingAfterFrames').value=value.padding_after_frames;
  try{localStorage.setItem('tv-cutter-padding',JSON.stringify(value));}catch{}
  if(savedOnDisk===false&&cached&&!paddingPending){
    paddingPending=value;try{localStorage.setItem('tv-cutter-padding-pending',JSON.stringify(value));}catch{}
  }
  paddingStatus(!state.token?'저장한 여유 설정을 불러오는 중…':paddingPending?'설정 저장 중…':validPaddingPreferences(saved)&&savedOnDisk?`✓ 앞 ${value.padding_before_frames} · 뒤 ${value.padding_after_frames}프레임을 기억했습니다.`:'값을 바꾸면 자동으로 기억합니다.');
  updatePaddingHint();flushPaddingPreferences();
}
function paddingEdited(){
  updatePaddingHint();
  try{paddingPending=paddingValues();}catch{return;}
  for(const key of ['tv-cutter-padding','tv-cutter-padding-pending'])try{localStorage.setItem(key,JSON.stringify(paddingPending));}catch{}
  paddingStatus('설정 저장 중…');
  clearTimeout(paddingSaveTimer);paddingSaveTimer=setTimeout(flushPaddingPreferences,400);
}
async function flushPaddingPreferences(options={}){
  clearTimeout(paddingSaveTimer);
  if(paddingSaving)return paddingSaving;
  if(!state.token||!state.paddingPreferencesSupported||!paddingPending)return;
  paddingSaving=(async()=>{
    while(paddingPending){
      const value=paddingPending;paddingPending=null;
      try{
        const saved=await api('/api/ui-settings',value,{keepalive:Boolean(options.keepalive)});
        if(!validPaddingPreferences(saved)||saved.padding_before_frames!==value.padding_before_frames||saved.padding_after_frames!==value.padding_after_frames)throw Error('여유 설정을 확인하지 못했습니다.');
        if(!paddingPending){
          try{localStorage.removeItem('tv-cutter-padding-pending');}catch{}
          paddingStatus(`✓ 앞 ${value.padding_before_frames} · 뒤 ${value.padding_after_frames}프레임을 기억했습니다.`);
        }
      }catch{
        paddingPending=paddingPending||value;
        paddingStatus('설정 저장을 다시 시도합니다. 입력값은 보관했습니다.',true);
        paddingSaveTimer=setTimeout(flushPaddingPreferences,5000);break;
      }
    }
  })();
  try{await paddingSaving;}finally{paddingSaving=null;}
}
// END PADDING PREFERENCES
const paddingSaveLabel=document.createElement('p');paddingSaveLabel.id='paddingSaveStatus';paddingSaveLabel.className='hint';paddingSaveLabel.setAttribute('role','status');$('paddingHint').after(paddingSaveLabel);
window.addEventListener('pagehide',()=>{void flushPaddingPreferences({keepalive:true});});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')void flushPaddingPreferences({keepalive:true});});
function exportStartNumber(){
  const input=$('exportStartNumber'),value=Number(input.value);
  if(input.value.trim()===''||!Number.isInteger(value)||value<1||value>9999)throw new Error('저장 시작 번호는 1~9999 사이의 정수로 입력하세요.');
  const count=state.segments.filter(s=>s.selected).length;
  if(value+count-1>9999)throw new Error('마지막 파일 번호가 9999를 넘습니다. 시작 번호를 낮춰 주세요.');
  return value;
}
function exportFilenamePrefix(){
  const value=$('exportFilename').value.trim();
  if(!value||value.length>160)throw new Error('저장 파일명은 1~160자 안에서 입력하세요.');
  if(/[<>:"/\\|?*\x00-\x1f]/.test(value)||value.endsWith('.'))throw new Error('저장 파일명에는 경로 구분자나 <>:"/\\|?* 문자를 쓸 수 없습니다.');
  return value;
}
function updateExportFilename(){
  const path=state.pendingReview?.payload.path||state.source||'',id=state.pendingReview?.id||state.analysisId||'';
  const key=path+'|'+id;
  if(key!==state.exportNameKey){
    const samePath=path&&path===state.exportNamePath;
    const job=state.pendingReview||[state.job,state.summaryJob].find(j=>j?.id===id);
    const local=id?localReviewDraft(id):null,remote=job?.draft;
    const newest=local&&(local.updated||0)>=(remote?.updated||0)?local:remote;
    let remembered=null;try{if(id)remembered=localStorage.getItem('tv-cutter-export-name-'+id);}catch{}
    const basename=(state.pendingReview?.info||state.info)?.display_name||path.split(/[\\/]/).pop().replace(/\.[^.]+$/,'');
    $('exportFilename').value=remembered??newest?.filename_prefix??(samePath?$('exportFilename').value:basename);
    state.exportNameKey=key;state.exportNamePath=path;
  }
  const ready=Boolean(path&&state.info&&state.source&&$('sourcePath').value.trim()===state.source&&!state.pendingReview);
  $('exportFilename').disabled=!ready||busy()||Boolean(state.restoringReview)||!state.exportNameSupported;
  const hint=$('exportFilenameHint');hint.classList.remove('error');
  if(!path){hint.textContent='원본을 선택하면 확장자를 뺀 원본 파일명을 기본값으로 넣습니다.';return true;}
  if(!state.exportNameSupported){hint.textContent='파일명 지정은 서버 업데이트 후 화면을 새로고침하면 사용할 수 있습니다.';return true;}
  try{
    const name=exportFilenamePrefix(),start=exportStartNumber(),count=state.segments.filter(s=>s.selected).length;
    hint.textContent=`저장 예시: ${name} ${String(start).padStart(4,'0')}.ts${count>1?` ~ ${name} ${String(start+count-1).padStart(4,'0')}.ts`:''}`;
    return true;
  }catch(e){hint.textContent=e.message;hint.classList.add('error');return false;}
}
function updateExportNumberHint(){
  const hint=$('exportNumberHint');
  try{
    const start=exportStartNumber(),count=state.segments.filter(s=>s.selected).length;
    const first=String(start).padStart(4,'0'),last=String(start+Math.max(1,count)-1).padStart(4,'0');
    hint.textContent=count?`선택한 ${count}개 구간을 ${first}.ts부터 ${last}.ts까지 순서대로 저장합니다.`:`첫 파일을 ${first}.ts부터 순서대로 저장합니다. 기본값은 1입니다.`;
    hint.classList.remove('error');return true;
  }catch(e){hint.textContent=e.message;hint.classList.add('error');return false;}
}
function updateButtons(){
  if(state.closed){document.querySelectorAll('button').forEach(b=>b.disabled=true);return;}
  const ready=Boolean(profile()),restoring=Boolean(state.restoringReview),guessing=Boolean(state.guessing),blocked=busy()||restoring||Boolean(state.joining);
  const pending=Boolean(state.pendingReview),sourceReady=!pending&&Boolean(state.info&&state.source&&$('sourcePath').value.trim()===state.source);
  const selected=state.segments.filter(s=>s.selected).length;
  const numberingReady=updateExportNumberHint(),namingReady=updateExportFilename();
  $('exportStartNumber').disabled=blocked||!state.exportNumberSupported;
  $('analyze').disabled=blocked||guessing||Boolean(state.analysisSubmitting);
  $('analyze').textContent=guessing?'인물 추정 중':blocked?'작업 처리 중':state.personNeedsChoice?'인물을 직접 선택하세요':ready?'자동 탐색 시작':'인물을 먼저 등록하세요';
  $('openReference').disabled=blocked||guessing;
  $('export').disabled=blocked||guessing||(!pending&&(!sourceReady||!selected||!numberingReady||!namingReady||!$('reviewConfirmed').checked));
  $('export').textContent=restoring?'원본 불러오는 중…':pending?'보관 결과 불러와 저장 준비':'선택 구간 저장';
  $('export').classList.toggle('primary',pending);
  $('reviewConfirmed').disabled=blocked||!sourceReady;
  $('sourcePath').disabled=blocked;$('resumeJob').disabled=blocked||Boolean(state.resuming);
  $('loadSource').disabled=blocked;$('browseSource').disabled=blocked;
  $('browseJoined').disabled=blocked||!state.joinedSourceSupported;
  $('addSegment').disabled=!sourceReady||blocked;
  $('resetSegments').disabled=blocked||Boolean(state.analysisSubmitting)||!state.segments.length;
  $('undoReset').disabled=blocked||!state.resetUndo;$('voiceStrict').disabled=blocked;
  $('openStartPicker').disabled=!sourceReady||blocked||Boolean(state.analysisSubmitting);$('openEndPicker').disabled=$('openStartPicker').disabled;
  $('previewSource').disabled=!sourceReady||restoring;
  $('guessPerson').disabled=blocked||guessing||!sourceReady||!state.profiles.length||!state.guessSupported;
  $('guessPerson').textContent=guessing?'얼굴 비교 중…':'인물 자동 추정';
  $('autoGuessPerson').disabled=!state.guessSupported;
  $('reviewUnlock').classList.toggle('hidden',!pending);
  for(const id of ['restoreReview','restoreReviewAtList']){
    $(id).disabled=blocked||!pending;
    $(id).textContent=restoring?'원본 불러오는 중…':id==='restoreReview'?'이 결과 이어서 편집':'이어서 편집';
  }
  const status=$('exportStatus');
  status.classList.toggle('error',pending&&Boolean(state.reviewRestoreError));
  status.textContent=busy()?'진행 중인 작업을 마친 뒤 저장할 수 있습니다.':guessing?'인물 추정이 끝난 뒤 저장할 수 있습니다.':restoring?'보관된 구간의 원본 영상을 확인하고 있습니다.':pending?(state.reviewRestoreError||'아래 버튼으로 원본과 보관된 구간을 불러오세요. 새로 탐색하지 않습니다.'):!sourceReady?'영상 파일을 선택하거나 보관된 결과를 열어 주세요.':!selected?'저장할 구간을 하나 이상 선택하세요.':!$('reviewConfirmed').checked?'구간을 확인한 뒤 위의 ‘선택한 구간의 앞뒤 목소리를 확인했습니다’를 체크하면 저장할 수 있습니다.':`${selected}개 구간을 저장할 준비가 되었습니다.`;
  updateQueueButtons();
}
// BEGIN REVIEW RECOVERY RULES
function reviewSegments(job,localDraft=null){
  if(Array.isArray(localDraft))localDraft={segments:localDraft,updated:0};
  const valid=rows=>Array.isArray(rows)&&rows.every(s=>s&&Number.isFinite(s.start)&&Number.isFinite(s.end)&&s.start>=0&&s.start<s.end&&s.end<=(job.info?.duration??Infinity)+.001);
  const drafts=[job.draft,localDraft].filter(d=>d&&valid(d.segments));
  drafts.sort((a,b)=>(b.updated||0)-(a.updated||0));
  const rows=drafts[0]?.segments??(valid(job.segments)?job.segments:[]);
  return rows.map(s=>({...s,selected:s.selected!==false}));
}
function chooseReview(jobs,preferredId=null){
  // A deliberately cleared draft is the most recent editing decision, including zero clips.
  const candidates=jobs.filter(j=>j.kind==='analysis'&&j.status==='complete'&&j.payload?.path&&j.info&&(reviewSegments(j).length||Array.isArray(j.draft?.segments)&&j.draft.segments.length===0));
  return candidates.find(j=>j.id===preferredId)||candidates.sort((a,b)=>(b.completed||b.created||0)-(a.completed||a.created||0))[0]||null;
}
function preferredReviewId(jobs,serverId,browserId){
  return jobs.filter(j=>j.kind==='export'&&j.status==='running'&&j.payload?.analysis_id)
    .sort((a,b)=>(b.created||0)-(a.created||0))[0]?.payload.analysis_id||serverId||browserId;
}
// END REVIEW RECOVERY RULES
function localReviewDraft(id){try{return JSON.parse(localStorage.getItem('tv-cutter-draft-'+id));}catch{return null;}}
function rememberReview(id){
  try{localStorage.setItem('tv-cutter-last-review',id);localStorage.removeItem('tv-cutter-dismissed-review');}catch{}
  if(state.reviewPersistenceSupported&&state.rememberedReview!==id){
    state.rememberedReview=id;
    api('/api/review-current',{id}).catch(()=>{if(state.rememberedReview===id)state.rememberedReview=null;});
  }
}
function dismissReview(){
  const id=state.analysisId||state.pendingReview?.id;
  if(id)try{localStorage.setItem('tv-cutter-dismissed-review',id);}catch{}
  state.pendingReview=null;$('savedReview').classList.add('hidden');
}
function renderReviewSaveStatus(){
  const label=$('reviewSaveStatus');
  label.classList.remove('error');
  if(state.pendingReview){label.textContent=`${state.segments.length}개 구간 목록이 보관되어 있습니다. ‘이어서 편집’을 누르면 재생·수정·저장할 수 있습니다.`;return;}
  if(!state.analysisId){label.textContent='탐색 결과와 경계 수정은 자동 보관됩니다. 영상 파일 저장은 별도입니다.';return;}
  if(draftPending.has(state.analysisId)){
    label.textContent=state.draftSaveFailed?'서버 보관을 다시 시도하고 있습니다. 수정값은 이 브라우저에도 보관했습니다.':'구간 수정값 보관 중…';
    label.classList.toggle('error',Boolean(state.draftSaveFailed));
  }else label.textContent=`✓ ${state.segments.length}개 구간 목록 자동 보관됨 · 영상 파일 저장은 별도입니다.`;
}
function showPendingReview(job){
  try{localStorage.setItem('tv-cutter-last-review',job.id);}catch{}
  state.pendingReview=job;state.reviewRestoreError=null;state.segments=reviewSegments(job,localReviewDraft(job.id));
  state.person=job.person||state.person;state.boundary=null;
  $('savedReview').classList.remove('hidden');
  $('savedReviewTitle').textContent=`자동 보관된 탐색 결과 · ${state.segments.length}개 구간`;
  $('savedReviewDetails').textContent=`${job.person||''} · ${new Date((job.completed||job.created)*1000).toLocaleString('ko-KR')} 완료`;
  $('savedReviewSource').textContent=job.payload.path;
  renderPeople();renderTarget();renderAnalysisSummary(job);renderSegments();renderReviewSaveStatus();
}
async function findStoredReview(jobs,serverReviewId=null){
  const sourceRequest=state.sourceLoadRevision||0;
  const candidates=[...jobs];let preferredId=null;
  try{
    let browserId=null;try{browserId=localStorage.getItem('tv-cutter-last-review');}catch{}
    const id=preferredReviewId(jobs,serverReviewId,browserId);
    preferredId=id;
    if(id&&/^[a-f0-9]{32}$/.test(id)&&!candidates.some(j=>j.id===id))candidates.push(await api('/api/job?'+new URLSearchParams({id})));
    const last=candidates.find(j=>j.id===id),local=localReviewDraft(id);
    if(last&&(last.draft||local)&&reviewSegments(last,local).length===0)return;
  }catch{}
  const job=chooseReview(candidates,preferredId);if(!job||state.source||sourceRequest!==(state.sourceLoadRevision||0))return;
  try{if(localStorage.getItem('tv-cutter-dismissed-review')===job.id)return;}catch{}
  if(reviewSegments(job,localReviewDraft(job.id)).length)showPendingReview(job);
}
function renderPeople(){const query=$('personSearch').value.trim();const people=state.people.filter(p=>p.name.includes(query));people.sort((a,b)=>(state.recentPeople?.[b.name]||0)-(state.recentPeople?.[a.name]||0)||b.files-a.files||a.name.localeCompare(b.name,'ko')); $('personCount').textContent=state.people.length;$('people').innerHTML=people.map(p=>`<button class="person ${p.name===state.person?'selected':''}" data-person="${esc(p.name)}"><span class="avatar">${esc(p.name.slice(-2))}</span><span>${esc(p.name)}${state.recentPeople?.[p.name]?'<small class="recent-label">최근</small>':''}${state.profiles.some(q=>q.name===p.name)?'<span class="registered"> ●</span>':''}</span><span class="person-num">${fmt(p.files)}</span></button>`).join('');$('people').querySelectorAll('[data-person]').forEach(b=>b.onclick=()=>{if(busy()||state.analysisSubmitting)return;cancelPersonGuess();state.personNeedsChoice=false;if(b.dataset.person===state.person){updateButtons();return;}if(busy()||state.analysisSubmitting){toast('진행 중인 작업이 끝난 뒤 인물을 바꿔 주세요.');return;}clearResults(false);state.person=b.dataset.person;state.segments=[];state.analysisId=null;state.boundary=null;renderSegments();renderBoundary();renderPeople();renderTarget();});}
function renderTarget(){restoreThresholdInputs();const p=state.people.find(p=>p.name===state.person);$('targetName').textContent=state.person;$('targetAvatar').textContent=state.person.slice(-2);$('targetCount').textContent=`기존 편집본 ${fmt(p?.files||0)}개`;$('profileStatus').textContent=profile()?'✓ 참고 얼굴 · 음성 등록 완료':'참고 얼굴과 음성을 등록해 주세요.';$('profileStatus').classList.toggle('ready',Boolean(profile()));$('openReference').textContent=profile()?'참고 얼굴 · 음성 다시 등록':'참고 영상으로 인물 등록';updateButtons();}
function guessStatus(message,error=false){$('guessStatus').textContent=message;$('guessStatus').classList.toggle('error',error);}
function cancelPersonGuess(){
  state.guessRevision=(state.guessRevision||0)+1;state.guessController?.abort();
  state.guessController=null;state.guessing=false;$('guessCandidates').replaceChildren();
  guessStatus(state.guessSupported===false?'현재 작업이 끝난 뒤 프로그램을 다시 실행하면 인물 자동 추정을 사용할 수 있습니다.':'등록된 얼굴 중에서 비교합니다. 탐색 범위를 정한 뒤 다시 추정할 수도 있습니다.');
}
async function guessTargetPerson(){
  requireSource();if(busy()||state.guessing)return;
  if(!state.guessSupported){guessStatus('현재 작업이 끝난 뒤 프로그램을 다시 실행하면 인물 추정을 사용할 수 있습니다.');return;}
  if(!state.profiles.length){guessStatus('먼저 인물의 참고 얼굴을 등록해 주세요.');return;}
  const range=analysisRange(),path=state.source;
  const revision=state.guessRevision=(state.guessRevision||0)+1;
  const controller=new AbortController();state.guessController=controller;state.guessing=true;
  if(!state.segments.length)state.personNeedsChoice=true;
  $('guessCandidates').replaceChildren();guessStatus('탐색 시작 부분의 12개 위치에서 등록된 얼굴을 비교하고 있습니다…');updateButtons();
  try{
    const result=await api('/api/guess-person',{path,...range},{signal:controller.signal});
    if(revision!==state.guessRevision||path!==state.source||path!==$('sourcePath').value.trim())return;
    const current=analysisRange();
    if(current.start!==range.start||current.end!==range.end){guessStatus('탐색 범위가 바뀌었습니다. 인물 자동 추정을 다시 눌러 주세요.');return;}
    if(busy())return;
    const selected=result.candidates.find(c=>c.id===result.selected);
    const preserved=state.segments.length>0;
    if(selected&&!preserved){
      state.person=selected.name;state.personNeedsChoice=false;renderPeople();renderTarget();
      guessStatus(`${selected.name} 자동 선택 · 확인한 ${result.sampled}개 위치 중 ${selected.hits}개에서 얼굴 일치. 다른 인물이면 후보나 인물 목록에서 선택하세요.`);
    }else if(preserved){guessStatus(`기존 구간과 인물은 유지했습니다. 추정 후보를 선택하면 그 인물로 바뀌며 현재 목록은 비워집니다. 보관된 탐색 결과는 최근 작업에 남습니다.`);}
    else if(result.candidates.length){guessStatus(`자동 선택할 만큼 확실하지 않습니다. 확인한 ${result.sampled}개 위치의 후보 중 직접 선택하세요.`);}
    else{guessStatus(`${result.sampled}개 위치에서 등록된 인물을 찾지 못했습니다. 진행자가 나오는 위치로 탐색 시작·끝을 바꿔 다시 추정하거나 직접 선택하세요.`);}
    if(result.sampled<result.planned)$('guessStatus').textContent+=' 일부 위치는 제한 시간 또는 화면 읽기 오류로 건너뛰었습니다.';
    $('guessCandidates').innerHTML=result.candidates.map(c=>`<button data-guess-profile="${esc(c.id)}">${esc(c.name)} · ${c.hits}/${result.sampled}개 위치</button>`).join('');
    $('guessCandidates').querySelectorAll('[data-guess-profile]').forEach(button=>button.onclick=()=>{
      if(busy())return;
      const candidate=result.candidates.find(c=>c.id===button.dataset.guessProfile);
      if(!candidate)return;
      if(candidate.name!==state.person){clearResults(false);state.person=candidate.name;renderPeople();renderTarget();}
      else cancelPersonGuess();
      state.personNeedsChoice=false;
      guessStatus(`${candidate.name} 선택 · 자동 탐색 시작을 눌러 구간을 찾으세요.`);updateButtons();
    });
  }catch(e){if(revision===state.guessRevision&&e.name!=='AbortError')guessStatus(`인물을 추정하지 못했습니다: ${e.message} 직접 선택해 탐색할 수 있습니다.`,true);}
  finally{if(revision===state.guessRevision){state.guessing=false;state.guessController=null;updateButtons();}}
}
async function loadSource(){
  const path=$('sourcePath').value.trim();if(!path)throw new Error('영상 파일을 먼저 선택하세요.');
  const request=state.sourceLoadRevision=(state.sourceLoadRevision||0)+1;
  await flushDrafts();
  let info;
  try{info=await api('/api/metadata?'+new URLSearchParams({path}));}
  catch(error){if(request!==state.sourceLoadRevision||path!==$('sourcePath').value.trim())return;throw error;}
  if(request!==state.sourceLoadRevision||path!==$('sourcePath').value.trim())return;
  const changed=state.source!==path||Boolean(state.pendingReview),fresh=changed||!state.segments.length;
  if(changed)clearResults(false);
  state.source=path;state.info=info;
  if(fresh){state.sourceSession=(state.sourceSession||0)+1;resetSourcePreview();resetAnalysisDefaults();$('exportStartNumber').value=1;}
  if(changed){state.personNeedsChoice=false;state.reviewRestoreError=null;state.exportNameKey=null;state.exportNamePath=null;}
  $('sourceInfo').textContent=`${info.joined?`${info.display_name} · `:''}${size(info.bytes)} · ${info.width} × ${info.height} · ${info.fps.toFixed(2)} fps · ${timeString(info.duration).split('.')[0]}`;
  $('sourceWarning').textContent=info.warning;$('sourceWarning').classList.toggle('hidden',!info.warning);
  $('frameDuration').textContent=`1프레임 = ${(1000/info.fps).toFixed(2)}ms`;updatePaddingHint();applyRangePreset();updateButtons();
  if(changed&&$('autoGuessPerson').checked&&state.guessSupported&&!state.segments.length&&!busy())void guessTargetPerson().catch(e=>guessStatus(e.message,true));
}
function stopSegmentPlayback(){
  state.previewRevision=(state.previewRevision||0)+1;state.fullPreview=null;state.previewAutoplay=false;
  $('player').pause();$('previewLoading').classList.add('hidden');
}
function resetSourcePreview(position=0){
  stopSegmentPlayback();state.previewStart=position;state.previewPath=null;state.previewUrl=null;
  const player=$('player');player.removeAttribute('src');player.load();
  if(state.frameUrl)URL.revokeObjectURL(state.frameUrl);state.frameUrl=null;
  $('frameImage').removeAttribute('src');$('frameImage').classList.add('hidden');$('monitorEmpty').classList.remove('hidden');
  $('seekTime').value=timeString(position);$('absoluteTime').textContent=timeString(position);
  $('previewLabel').textContent='필요한 구간만 재생용으로 준비합니다';
}
async function showPreview(start,duration=20,options={}){
  requireSource();
  const path=state.source,revision=state.previewRevision=(state.previewRevision||0)+1;
  state.fullPreview=options.sequence||null;state.previewAutoplay=false;
  $('player').pause();$('previewLoading').classList.remove('hidden');$('frameImage').classList.add('hidden');
  try{
    const r=await api('/api/preview',{path,start:Math.max(0,start),duration});
    if(revision!==state.previewRevision||path!==state.source||path!==$('sourcePath').value.trim())return false;
    state.previewStart=r.start;state.previewUrl=r.url;state.previewPath=path;state.previewAutoplay=Boolean(options.autoplay);
    $('player').src=r.url;$('monitorEmpty').classList.add('hidden');
    $('previewLabel').textContent=options.label||`원본 ${timeString(r.start)}부터 · ${duration}초 위치 확인`;
    $('seekTime').value=timeString(r.start);$('player').load();return true;
  }catch(error){if(revision!==state.previewRevision||path!==state.source)return false;throw error;}
  finally{if(revision===state.previewRevision)$('previewLoading').classList.add('hidden');}
}
async function playSegmentChunk(sequence){
  const length=Math.min(60,sequence.end-sequence.next),start=sequence.next;
  sequence.next=start+length;
  const label=`${sequence.index+1}번 전체 구간 · ${(sequence.end-sequence.start).toFixed(2)}초 · ${timeString(sequence.start)} ~ ${timeString(sequence.end)}`;
  await showPreview(start,length,{sequence,autoplay:true,label});
}
async function playWholeSegment(index,{scroll=true}={}){
  const segment=state.segments[index];if(!segment)return;
  state.boundary=null;renderBoundary();$('segments').querySelectorAll('tr').forEach(row=>row.classList.remove('selected-row'));
  const sequence={index,path:state.source,start:segment.start,end:segment.end,next:segment.start};
  await playSegmentChunk(sequence);
  if(scroll&&state.fullPreview===sequence)$('player').closest('.monitor-card').scrollIntoView({behavior:'smooth',block:'start'});
}
function sceneLabel(segment){const reason=segment.reason||'';return reason.includes('얼굴')?'진행 화면 후보':reason.includes('목소리')?'음성만 · 보도 화면 후보':'직접 지정';}
function renderSegments(){const count=state.segments.length;$('segmentCount').textContent=count;$('emptyResults').classList.toggle('hidden',count>0);$('emptyResults').textContent=profile()?'잘라낼 구간이 없습니다. 일치 기준과 분석 위치를 확인한 뒤 자동 탐색을 시작하세요.':'인물의 참고 영상을 등록한 다음 자동 탐색을 시작하세요.';$('segmentsTable').classList.toggle('hidden',count===0);$('segments').innerHTML=state.segments.map((s,i)=>`<tr class="${state.boundary?.index===i?'selected-row':''}"><td><input type="checkbox" data-select="${i}" ${s.selected?'checked':''} aria-label="${i+1}번 구간 선택"></td><td>${String(i+1).padStart(2,'0')}<span class="clip-length">${(s.end-s.start).toFixed(2)}초</span></td><td><input data-time="start" data-index="${i}" value="${timeString(s.start)}" aria-label="${i+1}번 시작 시간"></td><td><input data-time="end" data-index="${i}" value="${timeString(s.end)}" aria-label="${i+1}번 끝 시간"></td><td><span class="reason">${esc(s.reason||'직접 추가')}</span><span class="scene-label">${esc(sceneLabel(s))}</span>${s.edge_warning?'<span class="edge-warning">다른 발언 경계 확인</span>':''}</td><td><button data-full-preview="${i}" aria-label="${i+1}번 전체 구간 재생" class="whole-segment">▶ 전체 구간 재생</button><div class="boundary-buttons"><button data-boundary="start" data-index="${i}">시작 경계 확인</button> <button data-boundary="end" data-index="${i}">끝 경계 확인</button></div></td></tr>`).join('');$('segments').querySelectorAll('[data-full-preview]').forEach(button=>button.onclick=async()=>{button.disabled=true;try{await playWholeSegment(Number(button.dataset.fullPreview));}catch(e){toast(e.message,true);}finally{button.disabled=false;}});$('segments').querySelectorAll('[data-select]').forEach(el=>el.onchange=()=>{state.segments[el.dataset.select].selected=el.checked;saveDraft();updateButtons();});$('segments').querySelectorAll('[data-time]').forEach(el=>{el.oninput=()=>editSegmentTime(el,false);el.onchange=()=>editSegmentTime(el,true);});$('segments').querySelectorAll('[data-boundary]').forEach(el=>el.onclick=async()=>{state.boundary={index:Number(el.dataset.index),key:el.dataset.boundary};renderBoundary();renderSegments();try{await showPreview(Math.max(0,state.segments[state.boundary.index][state.boundary.key]-2),6,{label:`${state.boundary.index+1}번 ${state.boundary.key==='start'?'시작':'끝'} 경계 확인 · 앞뒤 6초`});}catch(e){toast(e.message,true);}});if(state.pendingReview||queueProcessing())$('segments').querySelectorAll('input,button').forEach(el=>el.disabled=true);$('selectAll').disabled=Boolean(state.pendingReview)||queueProcessing();updateButtons();renderReviewSaveStatus();}
function renderBoundary(){const b=state.boundary;$('boundaryTools').classList.toggle('hidden',!b||!state.segments[b.index]);if(b&&state.segments[b.index])$('boundaryTitle').textContent=`${b.index+1}번 구간 · ${b.key==='start'?'시작':'끝'} ${timeString(state.segments[b.index][b.key])}`;}
function editSegmentTime(el,report){
  try{
    requireSource();
    const segment=state.segments[Number(el.dataset.index)],key=el.dataset.time,value=parseTime(el.value);
    if(value>state.info.duration||(key==='start'?value>=segment.end:value<=segment.start))throw new Error('시작은 끝보다 앞서야 하며 원본 길이 안에 있어야 합니다.');
    if(segment[key]!==value){stopSegmentPlayback();segment[key]=value;$('reviewConfirmed').checked=false;saveDraft();updateButtons();}
  }catch(e){if(report)toast(e.message,true);}
  if(report)renderSegments();
}
const draftPending=new Map();let draftTimer=null,draftSaving=null;
function saveDraft(){
  if(state.analysisId){
    rememberReview(state.analysisId);
    const draft={segments:state.segments.map(s=>({...s})),updated:Date.now()/1000};
    if(state.exportNameSupported)try{draft.filename_prefix=exportFilenamePrefix();}catch{}
    try{localStorage.setItem('tv-cutter-draft-'+state.analysisId,JSON.stringify(draft));}catch{}
    draftPending.set(state.analysisId,draft);clearTimeout(draftTimer);draftTimer=setTimeout(flushDrafts,500);
  }
  renderBoundary();renderReviewSaveStatus();
}
async function flushDrafts(){
  clearTimeout(draftTimer);if(draftSaving)return draftSaving;
  draftSaving=(async()=>{
    for(const [id,draft] of draftPending){
      try{
        await api('/api/draft',{id,segments:draft.segments,...(draft.filename_prefix!==undefined?{filename_prefix:draft.filename_prefix}:{})},{keepalive:true});
        if(draftPending.get(id)===draft)draftPending.delete(id);state.draftSaveFailed=false;renderReviewSaveStatus();
      }catch{state.draftSaveFailed=true;renderReviewSaveStatus();break;}
    }
  })();
  try{await draftSaving;}finally{draftSaving=null;if(draftPending.size)draftTimer=setTimeout(flushDrafts,4000);}
}
window.addEventListener('pagehide',()=>{flushDrafts();});
async function frameStep(direction){const b=state.boundary;if(!b)throw new Error('먼저 구간의 시작 또는 끝을 선택하세요.');const s=state.segments[b.index];const v=s[b.key]+direction/state.info.fps;if(v<0||v>state.info.duration||(b.key==='start'?v>=s.end:v<=s.start))return;stopSegmentPlayback();const revision=state.previewRevision,path=state.source,session=state.sourceSession;s[b.key]=v;$('reviewConfirmed').checked=false;saveDraft();renderSegments();const blob=await api('/api/frame',{path,time:v},{binary:true});if(revision!==state.previewRevision||path!==state.source||session!==state.sourceSession||state.boundary!==b)return;$('player').pause();if(state.frameUrl)URL.revokeObjectURL(state.frameUrl);state.frameUrl=URL.createObjectURL(blob);$('frameImage').src=state.frameUrl;$('frameImage').classList.remove('hidden');$('monitorEmpty').classList.add('hidden');$('absoluteTime').textContent=timeString(v);}
function browseError(error){$('browseCount').textContent=error.message||String(error);$('browseCount').classList.add('error');}
function updateBrowseControls(){
  $('browseUp').disabled=state.browseParent===null||Boolean(state.browseBusy);
  $('browseNative').disabled=!state.nativeFolderPicker||Boolean(state.nativeFolderPicking);
  updateQueueBrowse();
}
async function browse(path){
  const revision=state.browseRevision=(state.browseRevision||0)+1;
  state.browseBusy=true;$('browseCount').classList.remove('error');$('browseCount').textContent='폴더를 읽고 있습니다…';updateBrowseControls();
  try{
    const r=await api('/api/browse?'+new URLSearchParams({path,search:$('browseSearch').value}));
    if(revision!==state.browseRevision||!$('browseDialog').open)return;
    $('browsePath').value=r.path;state.browseParent=r.parent;
    try{if(r.path)localStorage.setItem('tv-cutter-browse-'+state.browseTarget,r.path);}catch{}
    $('browseCount').textContent=r.computer?`${fmt(r.total)}개 드라이브 · 원하는 드라이브를 여세요.`:`${fmt(r.total)}개${r.total>300?' · 처음 300개만 표시, 검색어로 좁혀 주세요.':''}`;
    state.queueBrowseEntries=r.entries;
    $('browseEntries').innerHTML=r.entries.map((e,i)=>state.browseTarget==='queue'&&!e.directory?`<label class="entry queue-file-entry"><input type="checkbox" data-queue-file="${i}" aria-label="대기열 선택 ${esc(e.name)}" ${state.queueBrowseSelection?.has(e.path)?'checked':''}><span>${esc(e.name)}</span><small>${size(e.bytes)}</small></label>`:`<button class="entry" data-entry="${i}"><span>${e.directory?'▣':'▷'}</span><span>${esc(e.name)}</span><small>${e.directory?r.computer?'드라이브':'폴더':size(e.bytes)}</small></button>`).join('');
    $('browseEntries').querySelectorAll('[data-queue-file]').forEach(el=>el.onchange=()=>{const path=r.entries[Number(el.dataset.queueFile)].path;if(el.checked)state.queueBrowseSelection.set(path,true);else state.queueBrowseSelection.delete(path);updateQueueBrowse();});
    updateQueueBrowse();
    $('browseEntries').querySelectorAll('[data-entry]').forEach(button=>button.onclick=async()=>{
      const entry=r.entries[button.dataset.entry];
      try{
        if(entry.directory){$('browseSearch').value='';await browse(entry.path);}
        else{$('browseDialog').close();if(state.browseTarget==='source'){$('sourcePath').value=entry.path;await loadSource();}else{$('referencePath').value=entry.path;await prepareReference();}}
      }catch(e){if($('browseDialog').open)browseError(e);else if($('referenceDialog').open)referenceError(e);else toast(e.message,true);}
    });
  }catch(e){if(revision===state.browseRevision)browseError(e);}
  finally{if(revision===state.browseRevision){state.browseBusy=false;updateBrowseControls();}}
}
function sourceFolder(path){const i=Math.max(path.lastIndexOf('\\'),path.lastIndexOf('/'));return i>=0?path.slice(0,i+1):'';}
async function openBrowse(target){
  if(target==='queue')state.queueBrowseSelection=new Map();
  state.browseTarget=target;state.browseParent=null;$('browseSearch').value='';$('browseDialog').showModal();
  updateQueueBrowse();
  let path=sourceFolder((target==='reference'?$('referencePath'):$('sourcePath')).value.trim());
  try{path=localStorage.getItem('tv-cutter-browse-'+target)||path;}catch{}
  await browse(path);
}
async function chooseWindowsFolder(){
  const revision=state.browseRevision,target=state.browseTarget;
  state.nativeFolderPicking=true;updateBrowseControls();$('browseCount').classList.remove('error');
  $('browseCount').textContent='Windows 폴더 선택 창에서 원하는 폴더를 고르세요.';
  try{
    const selected=await api('/api/pick-folder',{path:$('browsePath').value.trim()});
    if(!$('browseDialog').open||revision!==state.browseRevision||target!==state.browseTarget)return;
    if(selected.cancelled){$('browseCount').textContent='폴더 선택을 취소했습니다.';return;}
    $('browseSearch').value='';await browse(selected.path);
  }finally{state.nativeFolderPicking=false;updateBrowseControls();}
}
function referenceStatus(message,kind=''){
  $('referenceMessage').textContent=message;
  $('referenceMessage').className=kind;
}
function referenceError(error){
  referenceStatus(error.message||String(error),'error');
  if($('browseDialog').open)$('browseCount').textContent=error.message||String(error);
}
function referenceCurrent(revision){return $('referenceDialog').open&&state.referenceRevision===revision;}
function referenceKey(){return `${$('referencePath').value.trim()}|${Number($('faceTime').value)}`;}
function referenceVoiceRange(){
  const start=Number($('voiceStart').value),end=Number($('voiceEnd').value);
  if(!$('voiceStart').value.trim()||!$('voiceEnd').value.trim()||!Number.isFinite(start+end)||start<0||end-start<1.5||end-start>30)
    throw new Error('음성은 대상 인물 혼자 말하는 1.5~30초 구간으로 지정하세요.');
  if(!state.referenceInfo||end>state.referenceInfo.duration)
    throw new Error(`음성 끝은 영상 길이(${state.referenceInfo?.duration.toFixed(2)||'?'}초) 이내로 지정하세요.`);
  return {start,end};
}
function updateReferenceControls(){
  const locked=Boolean(state.referenceSaving);
  const loading=Boolean(state.referencePreparing);
  const faceReady=state.faceIndex!==null&&state.faceKey===referenceKey();
  let voiceReady=false;try{referenceVoiceRange();voiceReady=true;}catch{}
  $('saveReference').disabled=locked||loading||state.faceBusy||!faceReady||!voiceReady||!$('soloConfirmed').checked;
  $('saveReference').textContent=locked?'등록하고 있습니다…':'얼굴 · 목소리 등록';
  ['referenceRoot','referenceSample','referencePath','browseReference','loadReferencePath','faceTime','voiceStart','voiceEnd','soloConfirmed'].forEach(id=>$(id).disabled=locked);
  $('loadFaces').disabled=locked||loading||state.faceBusy||!state.referenceInfo;
  $('faceFromPlayer').disabled=locked||loading||state.faceBusy||!state.referencePlayerPath;
  ['previewReference','previewReferenceAll'].forEach(id=>$(id).disabled=locked||loading||state.previewBusy||!state.referenceInfo);
  ['voiceStartFromPlayer','voiceEndFromPlayer'].forEach(id=>$(id).disabled=locked||loading||!state.referencePlayerPath);
  $('referenceDialog').querySelector('[data-close]').disabled=locked;
}
function referenceGuide(){
  if(state.referenceSaving){referenceStatus('얼굴과 목소리를 저장하고 있습니다…');return;}
  if(state.referencePreparing){referenceStatus('1단계 · 참고 영상과 얼굴 후보를 준비하고 있습니다…');return;}
  if(!state.referenceInfo){referenceStatus('1단계 · 사용할 참고 영상을 선택하세요.');return;}
  if(state.faceIndex===null||state.faceKey!==referenceKey()){referenceStatus('2단계 · 얼굴 후보 중 등록할 인물의 얼굴을 클릭하세요.');return;}
  try{referenceVoiceRange();}catch(e){referenceError(e);return;}
  referenceStatus($('soloConfirmed').checked?'준비됐습니다. 아래 등록 버튼을 누르세요.':'3단계 · 음성을 듣고, 이 사람만 말하는 구간인지 확인란을 체크하세요.');
}
function resetReference(){
  state.referenceRevision=(state.referenceRevision||0)+1;
  state.faceRequest=(state.faceRequest||0)+1;
  state.previewRequest=(state.previewRequest||0)+1;
  state.faceIndex=null;state.faceKey=null;state.referenceInfo=null;state.referencePlayerPath=null;
  state.referencePreparing=false;state.faceBusy=false;state.previewBusy=false;
  $('faces').innerHTML='<span class="muted">참고 영상을 불러오면 얼굴 후보가 여기에 표시됩니다.</span>';
  $('faceSelectionStatus').textContent='아직 선택한 얼굴이 없습니다.';
  $('soloConfirmed').checked=false;
  $('referencePlayer').pause();$('referencePlayer').removeAttribute('src');$('referencePlayer').load();
  $('referencePosition').textContent='원본 위치 00:00:00.000';
  $('referenceInfo').textContent='';$('referenceAudioStatus').textContent='위 영상의 재생 버튼으로 목소리를 확인하세요.';
  $('referenceLoading').classList.add('hidden');
  referenceGuide();updateReferenceControls();
}
async function prepareReference(){
  resetReference();
  const revision=state.referenceRevision,path=$('referencePath').value.trim();
  if(!path){referenceError(new Error('참고 영상을 선택하거나 파일 경로를 입력하세요.'));return;}
  state.referencePreparing=true;referenceGuide();updateReferenceControls();
  try{
    const info=await api('/api/metadata?'+new URLSearchParams({path}));
    if(!referenceCurrent(revision))return;
    if(!info.has_audio||info.duration<1.5)throw new Error('음성이 있는 1.5초 이상의 참고 영상을 선택하세요.');
    state.referenceInfo=info;
    $('referenceInfo').textContent=`길이 ${timeString(info.duration)} · 얼굴을 선택한 뒤 음성을 확인하세요.`;
    $('faceTime').value=Math.min(2,info.duration/2).toFixed(2);
    $('voiceStart').value=Math.min(1,Math.max(0,info.duration-2)).toFixed(2);
    $('voiceEnd').value=Math.min(8,info.duration).toFixed(2);
    ['faceTime','voiceStart','voiceEnd'].forEach(id=>$(id).max=info.duration);
    const results=await Promise.allSettled([findFaces(revision),referencePreview(true,revision)]);
    if(!referenceCurrent(revision))return;
    state.referencePreparing=false;
    const failures=results.filter(r=>r.status==='rejected');
    if(failures.length)referenceError(failures[0].reason);else referenceGuide();
  }catch(e){if(referenceCurrent(revision))referenceError(e);}
  finally{if(referenceCurrent(revision)){state.referencePreparing=false;updateReferenceControls();}}
}
async function openReference(){
  $('referenceTitle').textContent=`${state.person} · 참고 인물 등록`;
  $('referenceRoot').innerHTML='<option value="">모든 Edited 폴더</option>'+(state.archiveRoots||[]).map(path=>`<option value="${esc(path)}">${esc(path)}</option>`).join('');
  $('referenceDialog').showModal();
  $('referenceDialog').querySelector('.reference-body').scrollTop=0;
  await loadReferenceSamples();
}
async function loadReferenceSamples(){
  resetReference();
  referenceStatus('기존 편집본 목록을 불러오고 있습니다…');
  const revision=state.referenceRevision;
  const samples=await api('/api/samples?'+new URLSearchParams({name:state.person,root:$('referenceRoot').value}));
  if(!referenceCurrent(revision))return;
  $('referenceSample').innerHTML=samples.map(s=>`<option value="${esc(s.path)}">${esc(s.name)} · ${esc(s.path.slice(0,2))} · ${size(s.bytes)}</option>`).join('')||'<option>기존 편집본 없음 · 파일을 직접 선택하세요</option>';
  $('referencePath').value=samples[0]?.path||'';
  if(samples.length)await prepareReference();else referenceGuide();
}
async function findFaces(revision=state.referenceRevision){
  const path=$('referencePath').value.trim(),time=Number($('faceTime').value),key=referenceKey();
  if(!$('faceTime').value.trim()||!Number.isFinite(time)||time<0||time>=state.referenceInfo.duration)
    throw new Error('얼굴 화면 위치는 참고 영상 길이 안의 시간으로 지정하세요.');
  const request=++state.faceRequest;
  state.faceIndex=null;state.faceKey=null;state.faceBusy=true;
  $('faceSelectionStatus').textContent='이 화면의 얼굴을 찾고 있습니다…';updateReferenceControls();
  try{
    const faces=await api('/api/faces',{path,time});
    if(!referenceCurrent(revision)||request!==state.faceRequest||key!==referenceKey())return;
    $('faces').innerHTML=faces.map(f=>`<button class="face" data-index="${f.index}" aria-label="${f.index+1}번째 얼굴 선택" aria-pressed="false"><img alt="참고 얼굴 ${f.index+1}" src="${f.image}"><span>얼굴 ${f.index+1} 선택</span></button>`).join('')||'<span class="muted">이 화면에서 얼굴을 찾지 못했습니다. 아래에서 화면 위치를 바꿔 주세요.</span>';
    $('faceSelectionStatus').textContent=faces.length?`${faces.length}개의 얼굴을 찾았습니다. 대상 인물의 얼굴을 클릭하세요.`:'얼굴 후보가 없습니다. 다른 화면 위치나 편집본을 선택하세요.';
    $('faces').querySelectorAll('[data-index]').forEach(b=>b.onclick=()=>{
      if(state.referenceSaving)return;
      state.faceIndex=Number(b.dataset.index);state.faceKey=key;
      $('faces').querySelectorAll('button').forEach(el=>{const chosen=el===b;el.classList.toggle('chosen',chosen);el.setAttribute('aria-pressed',String(chosen));el.querySelector('span').textContent=chosen?'✓ 선택됨':`얼굴 ${Number(el.dataset.index)+1} 선택`;});
      $('faceSelectionStatus').textContent=`✓ ${state.person}의 참고 얼굴을 선택했습니다.`;
      referenceGuide();updateReferenceControls();
    });
  }finally{if(referenceCurrent(revision)&&request===state.faceRequest){state.faceBusy=false;updateReferenceControls();}}
}
async function referencePreview(all=false,revision=state.referenceRevision){
  const range=all?{start:0,end:Math.min(30,state.referenceInfo.duration)}:referenceVoiceRange();
  const path=$('referencePath').value.trim(),request=++state.previewRequest;
  state.previewBusy=true;$('referenceLoading').classList.remove('hidden');updateReferenceControls();
  try{
    const r=await api('/api/preview',{path,start:range.start,duration:range.end-range.start});
    if(!referenceCurrent(revision)||request!==state.previewRequest)return;
    state.referencePreviewStart=r.start;state.referencePlayerPath=path;
    $('referencePlayer').src=r.url;$('referencePlayer').load();
    $('referencePosition').textContent=`원본 위치 ${timeString(r.start)}`;
    $('referenceAudioStatus').textContent=all?'재생 버튼을 눌러 목소리를 확인하세요.':`${timeString(range.start)} ~ ${timeString(range.end)} 구간입니다. 위 재생 버튼을 누르세요.`;
  }finally{if(referenceCurrent(revision)&&request===state.previewRequest){state.previewBusy=false;$('referenceLoading').classList.add('hidden');updateReferenceControls();}}
}
function currentReferenceTime(){
  if(state.referencePlayerPath!==$('referencePath').value.trim()||!$('referencePlayer').readyState)
    throw new Error('참고 영상이 재생 준비된 다음 사용하세요.');
  return Math.min(state.referenceInfo.duration,(state.referencePreviewStart||0)+$('referencePlayer').currentTime);
}
async function saveReference(){
  if(state.faceIndex===null||state.faceKey!==referenceKey())throw new Error('2단계에서 등록할 얼굴을 먼저 클릭하세요.');
  const {start,end}=referenceVoiceRange();
  if(!$('soloConfirmed').checked)throw new Error('3단계에서 음성을 듣고 확인란을 체크하세요.');
  const name=state.person,path=$('referencePath').value.trim();
  state.referenceSaving=true;referenceGuide();updateReferenceControls();
  try{
    const saved=await api('/api/enroll',{name,path,face_time:Number($('faceTime').value),face_index:state.faceIndex,voice_start:start,voice_end:end,solo_confirmed:true});
    // A successful save is immediately reflected, even if the following state refresh fails.
    state.profiles=state.profiles.filter(p=>p.name!==name);state.profiles.push({...saved,source:path});
    referenceStatus(`✓ ${name}의 얼굴과 목소리를 등록했습니다.`,'success');
    $('referenceDialog').close();renderPeople();renderTarget();toast(`${name}의 참고 얼굴과 음성을 등록했습니다.`);
  }finally{state.referenceSaving=false;updateReferenceControls();}
}
function renderAnalysisSummary(job){
  state.summaryJob=job||null;
  $('analysisSummary').classList.toggle('hidden',!job);
  if(!job)return;
  const face=job.segments.filter(s=>s.reason?.includes('얼굴')).length;
  const voice=job.segments.filter(s=>s.reason?.includes('목소리')).length;
  const p=job.payload;
  $('analysisSummary').textContent=`${job.person} · 얼굴 근거 ${face}개 / 목소리 근거 ${voice}개 (중복 가능) · 기준 얼굴 ${Number(p.face_threshold??.42).toFixed(2)}, 목소리 ${Number(p.voice_threshold??.60).toFixed(2)} · 여유 앞 ${p.padding_before_frames??p.padding_frames??3} / 뒤 ${p.padding_after_frames??p.padding_frames??3}프레임 · 범위 ${timeString(p.start||0)} ~ ${timeString(job.range?.[1]??p.end??((p.duration||0)>0?(p.start||0)+p.duration:job.info?.duration||0))}${!face&&voice?' · 얼굴 일치 없이 목소리만 잡혔습니다. 음성 기준과 참고 음성을 확인하세요.':''}`;
}
function clearResults(allowUndo=true){
  if(busy())throw new Error('진행 중인 작업을 먼저 중지한 뒤 구간을 리셋하세요.');
  cancelPersonGuess();
  state.resetUndo=allowUndo&&state.segments.length?{
    segments:state.segments.map(s=>({...s})),analysisId:state.analysisId,loadedJob:state.loadedJob,
    boundary:state.boundary?{...state.boundary}:null,job:state.job,summaryJob:state.summaryJob,pendingReview:state.pendingReview
  }:null;
  dismissReview();stopSegmentPlayback();state.watchVersion=(state.watchVersion||0)+1;clearTimeout(state.poll);
  state.segments=[];state.analysisId=null;state.loadedJob=null;state.boundary=null;state.job=null;
  $('reviewConfirmed').checked=false;$('selectAll').checked=true;
  $('player').pause();$('frameImage').classList.add('hidden');
  $('jobCard').classList.add('hidden');$('exportResult').classList.add('hidden');
  $('resetNotice').classList.toggle('hidden',!state.resetUndo);
  renderAnalysisSummary(null);renderSegments();renderBoundary();
}
function undoResultReset(){
  if(busy()||!state.resetUndo)return;
  const previous=state.resetUndo;state.resetUndo=null;
  Object.assign(state,previous);$('reviewConfirmed').checked=false;
  $('resetNotice').classList.add('hidden');
  if(previous.pendingReview){showPendingReview(previous.pendingReview);try{localStorage.removeItem('tv-cutter-dismissed-review');}catch{}}
  else{if(previous.analysisId)rememberReview(previous.analysisId);renderAnalysisSummary(previous.summaryJob);renderSegments();renderBoundary();}
  if(previous.job)renderJob(previous.job);
  toast('리셋 전 구간을 되돌렸습니다.');
}
function restoreAnalysis(job){
  cancelPersonGuess();
  const changed=state.source!==job.payload.path||state.analysisId!==job.id||Boolean(state.pendingReview);
  state.sourceLoadRevision=(state.sourceLoadRevision||0)+1;
  if(state.analysisId!==job.id)$('exportStartNumber').value=1;
  state.personNeedsChoice=false;
  state.pendingReview=null;$('savedReview').classList.add('hidden');rememberReview(job.id);
  state.resetUndo=null;$('resetNotice').classList.add('hidden');
  state.person=job.person||state.person;state.source=job.payload.path;$('sourcePath').value=state.source;
  state.info=job.info||state.info;state.analysisId=job.id;
  state.segments=reviewSegments(job,localReviewDraft(job.id));state.boundary=null;
  if(changed){state.sourceSession=(state.sourceSession||0)+1;resetSourcePreview(state.segments[0]?.start||0);}
  $('reviewConfirmed').checked=false;
  $('analysisStart').value=timeString(job.payload.start||0);
  $('analysisDuration').value='custom';
  const restoredEnd=job.range?.[1]??job.payload.end??((job.payload.duration||0)>0?Math.min(state.info.duration,(job.payload.start||0)+job.payload.duration):state.info.duration);
  $('analysisEnd').value=timeString(restoredEnd);updateRangeHint();
  updatePaddingHint();
  $('analysisMode').value=job.payload.analysis_mode||'presenter';
  $('sourceWarning').textContent=state.info?.warning||'';$('sourceWarning').classList.toggle('hidden',!state.info?.warning);
  // Saved per-person preferences are used for the next run; the summary keeps historical values.
  renderPeople();renderTarget();renderSegments();renderBoundary();renderAnalysisSummary(job);
  if(state.info){$('sourceInfo').textContent=`${state.info.joined?`${state.info.display_name} · `:''}${size(state.info.bytes)} · ${state.info.width} × ${state.info.height} · ${state.info.fps.toFixed(2)} fps · ${timeString(state.info.duration).split('.')[0]}`;$('frameDuration').textContent=`1프레임 = ${(1000/state.info.fps).toFixed(2)}ms`;}
  const remote=reviewSegments(job);
  if(state.segments.length!==remote.length||state.segments.some((s,i)=>s.start!==remote[i].start||s.end!==remote[i].end||s.selected!==remote[i].selected))saveDraft();
}
function renderJob(job){
  if(job.background_policy)renderPerformance(job.background_policy);
  noteCompletedPerson(job);state.job=job;if(job.status==='complete')renderPeople();
  $('jobCard').classList.remove('hidden');$('jobTitle').textContent=job.kind==='export'?'파일 저장':'인물 탐색';
  $('jobProgress').value=job.progress;$('jobMessage').textContent=job.message;
  $('cancelJob').classList.toggle('hidden',job.status!=='running');$('resumeJob').classList.toggle('hidden',!job.can_resume);
  const checkpoint=job.saved_at?`중간 저장 ${new Date(job.saved_at*1000).toLocaleTimeString('ko-KR')} · ${job.checkpoint_stage==='export'?`${job.saved_clips||0}개 파일 완료`:`${job.checkpoint_stage==='voice'?'목소리':'얼굴'} ${timeString(job.saved_position)}`}`:'';
  $('checkpointStatus').textContent=[job.payload.path,checkpoint].filter(Boolean).join(' · ');
  if(job.status==='complete'&&job.kind==='analysis'&&state.loadedJob!==job.id){state.loadedJob=job.id;restoreAnalysis(job);}
  if(job.kind==='export'&&job.output){$('exportResult').classList.remove('hidden');$('exportResult').textContent=(job.status==='complete'?'저장 완료: ':'출력 폴더: ')+job.output+(job.unavailable_sources?.length?' · 제외한 buffer: '+job.unavailable_sources.map(p=>p.path.split(/[\\/]/).pop()+(p.reason==='changed'?' (내용 변경)':' (없음)')).join(', '):'');}
  if(job.status==='error')toast(job.message,true);updateButtons();
}
async function watchJob(id){
  clearTimeout(state.poll);
  const version=state.watchVersion=(state.watchVersion||0)+1;
  const tick=async()=>{
    try{
      const job=await api('/api/job?'+new URLSearchParams({id}));
      if(version!==state.watchVersion)return;
      renderJob(job);
      if(job.status==='running')state.poll=setTimeout(tick,1400);
      else{const r=await api('/api/state');if(version===state.watchVersion)renderHistory(r.jobs);}
    }catch(e){
      if(version!==state.watchVersion)return;
      $('jobMessage').textContent='서버에 다시 연결하고 있습니다. 저장된 작업 내용을 복구하는 중입니다.';
      state.poll=setTimeout(tick,4000);
    }
  };
  await tick();
}
function renderHistory(jobs){$('history').innerHTML=jobs.length?jobs.map(j=>`<button data-job="${j.id}">${esc(j.kind==='analysis'?'인물 탐색':'파일 저장')} · ${esc(j.person||j.payload.person||'')}${j.kind==='analysis'&&j.status==='complete'?` · ${reviewSegments(j).length}개 구간`:''}<small>${new Date(j.created*1000).toLocaleString('ko-KR')} · ${esc({complete:'완료',running:'진행 중',error:'오류',cancelled:'중지',interrupted:'복구 필요',paused:'일시 정지'}[j.status]||j.status)}</small></button>`).join(''):'<div class="history-empty">아직 실행한 작업이 없습니다.</div>';$('history').querySelectorAll('[data-job]').forEach(b=>b.onclick=async()=>{if(busy())return;state.loadedJob=null;await watchJob(b.dataset.job);});}
async function openSavedReview(){
  const job=state.pendingReview;if(!job||busy()||state.restoringReview)return;
  state.restoringReview=true;state.reviewRestoreError=null;updateButtons();
  try{
    const info=await api('/api/metadata?'+new URLSearchParams({path:job.payload.path,allow_unavailable:'1'}));
    if(state.pendingReview!==job)return;
    if(info.bytes!==job.info.bytes)throw new Error('원본 파일 크기가 달라졌습니다. 보관된 결과는 유지했습니다. 원본을 확인하세요.');
    state.loadedJob=job.id;restoreAnalysis({...job,info});
    renderJob({...job,info});
    toast(`${state.segments.length}개 구간을 다시 열었습니다. 구간 확인 후 파일 저장의 확인란을 체크하고 ‘선택 구간 저장’을 누르세요.`);
  }catch(e){
    state.reviewRestoreError=`원본을 열지 못했습니다: ${e.message} 보관된 구간은 유지됩니다. 원본 드라이브 연결을 확인하고 다시 눌러 주세요.`;
    throw e;
  }finally{state.restoringReview=false;updateButtons();}
}
action('restoreReview',openSavedReview);
action('restoreReviewAtList',openSavedReview);
action('guessPerson',guessTargetPerson);
$('autoGuessPerson').onchange=()=>{
  try{localStorage.setItem('tv-cutter-auto-guess',String($('autoGuessPerson').checked));}catch{}
  if(!$('autoGuessPerson').checked){cancelPersonGuess();updateButtons();}
};
action('loadSource',loadSource);action('previewSource',()=>showPreview(parseTime($('seekTime').value)));action('browseSource',()=>openBrowse('source'));action('browseReference',()=>openBrowse('reference'));action('browseGo',()=>browse($('browsePath').value));action('browseUp',()=>state.browseParent!==null&&browse(state.browseParent));action('browseComputer',()=>{$('browseSearch').value='';return browse('');});action('browseNative',chooseWindowsFolder);action('openReference',openReference);action('loadFaces',findFaces);action('previewReference',referencePreview);action('saveReference',saveReference);action('frameBack',()=>frameStep(-1));action('frameForward',()=>frameStep(1));
action('browseJoined',()=>{$('queueAddMode').value='joined';updateQueueBrowse();return openBrowse('queue');});
action('loadReferencePath',prepareReference);
action('previewReferenceAll',()=>referencePreview(true));
action('faceFromPlayer',async()=>{$('faceTime').value=currentReferenceTime().toFixed(3);await findFaces();referenceGuide();});
action('voiceStartFromPlayer',()=>{$('voiceStart').value=currentReferenceTime().toFixed(3);$('soloConfirmed').checked=false;referenceGuide();});
action('voiceEndFromPlayer',()=>{$('voiceEnd').value=currentReferenceTime().toFixed(3);$('soloConfirmed').checked=false;referenceGuide();});
action('listenBoundary',()=>{if(!state.boundary)return;const b=state.boundary;return showPreview(Math.max(0,state.segments[b.index][b.key]-2),6,{label:`${state.boundary.index+1}번 ${state.boundary.key==='start'?'시작':'끝'} 경계 확인 · 앞뒤 6초`});});
action('usePlayerTime',()=>{const b=state.boundary;if(!b)return;const v=state.previewStart+$('player').currentTime,s=state.segments[b.index];if(v>state.info.duration||(b.key==='start'?v>=s.end:v<=s.start))throw new Error('현재 재생 위치가 구간 범위를 벗어납니다.');s[b.key]=v;$('reviewConfirmed').checked=false;saveDraft();renderSegments();});
action('addSegment',()=>{state.resetUndo=null;$('resetNotice').classList.add('hidden');const a=Math.min(parseTime($('seekTime').value),Math.max(0,state.info.duration-1));state.segments.push({start:a,end:Math.min(a+10,state.info.duration),selected:true,reason:'직접 추가',review:true});$('reviewConfirmed').checked=false;renderSegments();saveDraft();});
action('resetSegments',()=>{if(window.requestTimelineClear)window.requestTimelineClear();else if(confirm('모든 편집 구간을 비울까요? 원본 파일은 유지됩니다.')){clearResults();toast('구간을 비웠습니다. 기준을 조절한 뒤 다시 탐색하세요.');}});
action('undoReset',undoResultReset);
action('voiceStrict',()=>{$('voiceThreshold').value=Math.max(.80,Number($('voiceThreshold').value)||0).toFixed(2);thresholdEdited();toast('목소리 기준을 높였습니다. 자동 탐색을 다시 실행하면 적용됩니다.');});
action('analyze',async()=>{
  if(!state.source||!state.info||$('sourcePath').value.trim()!==state.source){
    toast('영상 파일을 먼저 선택하고 불러오세요.',true);$('sourcePath').focus();return;
  }
  if(state.personNeedsChoice){toast('인물을 자동 선택할 만큼 확실하지 않습니다. 후보나 아래 인물 목록에서 대상 인물을 선택하세요.',true);$('personSearch').focus();return;}
  const p=profile();if(!p)throw new Error('인물을 먼저 등록하세요.');
  const face=Number($('faceThreshold').value),voice=Number($('voiceThreshold').value);
  if(!Number.isFinite(face+voice)||face<.1||face>1||voice<.1||voice>1)throw new Error('일치 기준은 0.10~1.00 사이로 입력하세요.');
  const padding=paddingValues();
  const range=analysisRange();
  state.analysisSubmitting=true;updateButtons();
  try{
    const r=await api('/api/analyze',{path:state.source,profile:p.id,...range,duration:range.end-range.start,...padding,analysis_mode:$('analysisMode').value,face_threshold:face,voice_threshold:voice});
    clearResults(false);await watchJob(r.id);
  }finally{state.analysisSubmitting=false;updateButtons();}
});
action('cancelJob',async()=>{if(state.job)await api('/api/cancel',{id:state.job.id});});
action('resumeJob',async()=>{
  if(!state.job?.can_resume)return;
  state.resuming=true;updateButtons();
  try{const r=await api('/api/resume',{id:state.job.id});state.loadedJob=null;await watchJob(r.id);}
  finally{state.resuming=false;updateButtons();}
});
const exportConflictDialog=document.createElement('dialog');exportConflictDialog.id='exportConflictDialog';exportConflictDialog.className='timeline-clear-dialog';
exportConflictDialog.innerHTML='<h2>같은 이름의 파일이 있습니다</h2><p id="exportConflictSummary"></p><pre id="exportConflictPaths" style="max-height:180px;overflow:auto;white-space:pre-wrap;word-break:break-all"></pre><p>기존 파일은 유지하고, 새 작업 폴더에 별도로 저장합니다.</p><div class="timeline-clear-actions"><button id="exportConflictCancel">취소</button><button id="exportConflictContinue" class="primary">새 폴더에 별도 저장</button></div>';
document.body.append(exportConflictDialog);
function confirmExportConflicts(conflicts){
  $('exportConflictSummary').textContent=`선택한 저장 폴더와 이전 작업 폴더에서 ${conflicts.count}개를 찾았습니다.`;
  $('exportConflictPaths').textContent=conflicts.paths.join('\n')+(conflicts.count>50?'\n…처음 50개 표시':'');
  return new Promise(resolve=>{
    let accepted=false;
    $('exportConflictContinue').onclick=()=>{accepted=true;exportConflictDialog.close();};
    $('exportConflictCancel').onclick=()=>exportConflictDialog.close();
    exportConflictDialog.onclose=()=>resolve(accepted);exportConflictDialog.showModal();
  });
}
action('export',async()=>{
  if(state.pendingReview){await openSavedReview();return;}requireSource();
  const startNumber=exportStartNumber();
  if(startNumber!==1&&!state.exportNumberSupported)throw new Error('시작 번호를 지정하려면 서버를 업데이트한 뒤 화면을 새로고침하세요.');
  const filename=state.exportNameSupported?{filename_prefix:exportFilenamePrefix()}:{};
  await flushDrafts();await flushOutputFolder();
  const payload={path:state.source,person:state.person,analysis_id:state.analysisId,output:$('outputPath').value.trim(),mode:$('exportMode').value,start_number:startNumber,...filename,segments:state.segments.filter(s=>s.selected).map(s=>({start:s.start,end:s.end})),review_confirmed:$('reviewConfirmed').checked};
  if(state.exportConflictsSupported){
    const conflicts=await api('/api/export-check',payload);
    if(conflicts.count){if(!await confirmExportConflicts(conflicts))return;payload.confirmed_conflicts=conflicts.key;}
  }
  const r=await api('/api/export',payload);await watchJob(r.id);
});
action('shutdown',async()=>{await flushDrafts();await api('/api/shutdown',{});state.closed=true;clearTimeout(state.poll);$('modelStatus').textContent='프로그램 종료됨';toast('중간 저장 후 프로그램을 종료합니다. 다시 사용할 때 실행.cmd를 열고 최근 작업에서 이어하기를 누르세요.');document.querySelectorAll('button').forEach(b=>b.disabled=true);});
$('personSearch').oninput=renderPeople;
$('sourcePath').oninput=()=>{state.sourceLoadRevision=(state.sourceLoadRevision||0)+1;cancelPersonGuess();resetSourcePreview();state.info=null;$('sourceInfo').textContent='영상 파일을 선택하고 불러오기를 누르세요.';updateButtons();};
$('outputPath').oninput=outputFolderEdited;
$('exportFilename').oninput=()=>{
  if(state.analysisId)try{localStorage.setItem('tv-cutter-export-name-'+state.analysisId,$('exportFilename').value);}catch{}
  updateButtons();
  if(state.analysisId&&state.exportNameSupported)try{exportFilenamePrefix();saveDraft();}catch{}
};
$('exportStartNumber').oninput=updateButtons;
$('outputPath').onchange=()=>{outputFolderEdited();flushOutputFolder();};
['paddingBeforeFrames','paddingAfterFrames'].forEach(id=>{$(id).oninput=paddingEdited;$(id).onchange=()=>{paddingEdited();void flushPaddingPreferences();};});
$('browsePath').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();$('browseSearch').value='';browse(e.target.value).catch(browseError);}};
$('browseDialog').addEventListener('close',()=>{state.browseRevision=(state.browseRevision||0)+1;state.browseBusy=false;});
$('referenceRoot').onchange=()=>loadReferenceSamples().catch(referenceError);
$('referenceSample').onchange=()=>{$('referencePath').value=$('referenceSample').value;prepareReference().catch(referenceError);};
$('referencePath').oninput=()=>{resetReference();referenceStatus('경로를 입력한 뒤 불러오기를 누르세요.');};
$('faceTime').oninput=()=>{state.faceIndex=null;state.faceKey=null;state.faceRequest++;state.faceBusy=false;$('faces').innerHTML='화면 위치가 바뀌었습니다. 이 위치의 얼굴 찾기를 누르세요.';$('faceSelectionStatus').textContent='아직 선택한 얼굴이 없습니다.';referenceGuide();updateReferenceControls();};
['voiceStart','voiceEnd'].forEach(id=>$(id).oninput=()=>{$('soloConfirmed').checked=false;referenceGuide();updateReferenceControls();});
$('soloConfirmed').onchange=()=>{referenceGuide();updateReferenceControls();};
$('referencePlayer').ontimeupdate=()=>{$('referencePosition').textContent=`원본 위치 ${timeString((state.referencePreviewStart||0)+$('referencePlayer').currentTime)}`;};
$('referencePlayer').onerror=()=>{if($('referencePlayer').getAttribute('src')&&$('referenceDialog').open)referenceError(new Error('미리보기를 재생하지 못했습니다. 처음부터 보기를 다시 누르거나 다른 참고 파일을 선택하세요.'));};
$('referenceDialog').addEventListener('cancel',e=>{if(state.referenceSaving)e.preventDefault();});
$('referenceDialog').addEventListener('close',()=>{$('referencePlayer').pause();state.referenceRevision++;});
$('reviewConfirmed').onchange=updateButtons;$('selectAll').onchange=()=>{state.segments.forEach(s=>s.selected=$('selectAll').checked);saveDraft();renderSegments();};$('player').ontimeupdate=()=>{$('absoluteTime').textContent=timeString(state.previewStart+$('player').currentTime);};$('player').onplay=()=>{$('frameImage').classList.add('hidden');};$('player').onloadeddata=()=>{
  if(state.previewAutoplay&&$('player').getAttribute('src')===state.previewUrl){state.previewAutoplay=false;$('player').play().catch(()=>toast('영상의 재생 버튼을 눌러 전체 구간을 확인하세요.'));}
};$('player').onended=async()=>{
  const sequence=state.fullPreview;
  if(!sequence||sequence.path!==state.source||sequence.next>=sequence.end-.02)return;
  try{await playSegmentChunk(sequence);}catch(e){state.fullPreview=null;toast('다음 재생 구간을 준비하지 못했습니다. '+e.message,true);}
};$('exportMode').onchange=()=>{$('exportHint').textContent=$('exportMode').value==='copy'?'영상·음성을 원본 그대로 빠르게 복사하므로 재압축에 따른 화질 손실이 없습니다. 다만 키프레임·음성 패킷 경계 때문에 지정한 시작·끝과 앞뒤 목소리에 오차가 생길 수 있습니다.':'영상·음성을 다시 인코딩해 경계를 정밀하게 맞춥니다. 처리는 느리고 재압축으로 화질이 조금 달라질 수 있지만 원본 해상도는 유지합니다. 앞뒤 목소리와 여유 프레임을 세밀하게 맞출 때 사용하세요.';};document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$(b.dataset.close).close());let searchTimer;$('browseSearch').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>browse($('browsePath').value).catch(browseError),350);};
let thresholdPending={},thresholdSaving=null;
function thresholdStatus(message,error=false){
  $('thresholdSaveStatus').textContent=message;$('thresholdSaveStatus').classList.toggle('error',error);
}
function cachePendingThresholds(){try{localStorage.setItem('tv-cutter-threshold-pending',JSON.stringify(thresholdPending));}catch{}}
function validThresholds(values){return values&&['face_threshold','voice_threshold'].every(k=>Number.isFinite(values[k])&&values[k]>=.1&&values[k]<=1);}
function restorePendingThresholds(){
  try{
    const cached=JSON.parse(localStorage.getItem('tv-cutter-threshold-pending'))||{};
    for(const [name,values] of Object.entries(cached))if(validThresholds(values)){thresholdPending[name]=values;state.thresholds[name]=values;}
  }catch{}
  flushThresholdChanges();
}
function restoreThresholdInputs(){
  const values=state.thresholds[state.person]||{face_threshold:.42,voice_threshold:.80};
  $('faceThreshold').value=values.face_threshold.toFixed(2);$('voiceThreshold').value=values.voice_threshold.toFixed(2);
  thresholdStatus(thresholdPending[state.person]?'일치 기준을 저장하고 있습니다…':state.thresholds[state.person]?`${state.person}의 저장된 일치 기준입니다.`:'값을 바꾸면 이 인물의 일치 기준으로 자동 저장합니다.');
}
function thresholdEdited(){
  const values={face_threshold:Number($('faceThreshold').value),voice_threshold:Number($('voiceThreshold').value)};
  if(!validThresholds(values)){thresholdStatus('일치 기준은 0.10~1.00 사이로 입력하세요.',true);return;}
  const previous=state.thresholds[state.person];
  if(previous&&previous.face_threshold===values.face_threshold&&previous.voice_threshold===values.voice_threshold&&!thresholdPending[state.person])return;
  state.thresholds[state.person]=values;thresholdPending[state.person]=values;cachePendingThresholds();
  thresholdStatus('일치 기준을 저장하고 있습니다…');flushThresholdChanges();
}
function flushThresholdChanges(){
  if(thresholdSaving)return thresholdSaving;
  if(!state.token||!Object.keys(thresholdPending).length)return Promise.resolve();
  thresholdSaving=(async()=>{
    try{
      while(Object.keys(thresholdPending).length){
        const name=Object.keys(thresholdPending)[0],values=thresholdPending[name];
        await api('/api/thresholds',{name,...values},{keepalive:true});
        if(thresholdPending[name]===values)delete thresholdPending[name];
        cachePendingThresholds();
        if(name===state.person)thresholdStatus(thresholdPending[name]?'일치 기준을 저장하고 있습니다…':`${name}의 일치 기준을 저장했습니다.`);
      }
    }catch(e){thresholdStatus('저장을 완료하지 못했습니다. '+e.message,true);}
    finally{thresholdSaving=null;}
  })();
  return thresholdSaving;
}
['faceThreshold','voiceThreshold'].forEach(id=>{$(id).oninput=thresholdEdited;$(id).onchange=thresholdEdited;});
// One frame request at a time; fast scrubbing keeps only the latest position.
let sourcePicker=null;
function pickerCurrent(p,revision=p.revision){return sourcePicker===p&&$('startPickerDialog').open&&p.revision===revision;}
function pickerStatus(message,error=false){$('pickerStatus').textContent=message;$('pickerStatus').classList.toggle('error',error);}
function updatePickerControls(){
  const p=sourcePicker;
  $('applyPickerStart').disabled=!p||!p.ready||p.loading||p.path!==state.source||busy()||Boolean(state.analysisSubmitting);
  $('applyPickerEnd').disabled=$('applyPickerStart').disabled;
  const playing=p?.mode==='video'&&!$('pickerPlayer').paused;
  $('pickerPlay').disabled=!p||p.encoding||playing||(p.mode==='video'&&p.loading);
  $('pickerPause').disabled=!p||(!playing&&!(p.encoding&&p.wantPlayback));
  $('pickerPlaybackStatus').textContent=p?.encoding?'재생 준비 중':playing?'재생 중':p?.mode==='video'?'멈춤':'화면 확인 중';
}
function pickerPosition(p,time){
  p.position=Math.min(Math.max(0,time),Math.max(0,p.duration-.1));
  $('pickerSeek').value=p.position;
  $('pickerSeek').setAttribute('aria-valuetext',timeString(p.position));
  $('pickerPosition').textContent=timeString(p.position);
  $('pickerTime').value=timeString(p.position);
}
function selectPickerFrame(time,immediate=false){
  const p=sourcePicker;if(!p)return;
  if(!Number.isFinite(time))throw new Error('영상 위치를 확인하세요.');
  clearTimeout(p.timer);p.timer=null;p.revision++;p.mode='frame';p.ready=false;p.loading=true;p.pending=true;p.wantPlayback=false;p.autoplay=false;
  $('pickerPlayer').pause();pickerPosition(p,time);
  $('pickerLoading').textContent='선택한 화면을 불러오고 있습니다…';$('pickerLoading').classList.remove('hidden');
  pickerStatus('화면을 확인한 뒤 시작 또는 끝 위치로 적용하세요.');updatePickerControls();
  if(immediate)pumpPickerFrame(p);
  else p.timer=setTimeout(()=>{p.timer=null;pumpPickerFrame(p);},220);
}
async function pumpPickerFrame(p){
  if(!pickerCurrent(p)||p.frameRunning||!p.pending)return;
  p.frameRunning=true;p.pending=false;
  const revision=p.revision,time=p.position;
  let url;
  try{
    const blob=await api('/api/frame',{path:p.path,time},{binary:true});if(!pickerCurrent(p,revision))return;
    url=URL.createObjectURL(blob);const image=new Image();image.src=url;
    await image.decode();if(!pickerCurrent(p,revision))return;
    if(p.frameUrl)URL.revokeObjectURL(p.frameUrl);
    p.frameUrl=url;url=null;$('pickerFrame').src=p.frameUrl;
    $('pickerFrame').classList.remove('hidden');$('pickerPlayer').classList.add('hidden');
    p.ready=true;p.loading=false;$('pickerLoading').classList.add('hidden');updatePickerControls();
  }catch(e){
    if(pickerCurrent(p,revision)){p.loading=false;p.ready=false;$('pickerLoading').textContent='이 위치의 화면을 불러오지 못했습니다.';pickerStatus(e.message,true);updatePickerControls();}
  }finally{
    if(url)URL.revokeObjectURL(url);p.frameRunning=false;
    if(pickerCurrent(p)&&p.pending&&!p.timer)pumpPickerFrame(p);
  }
}
function openRangePicker(edge='start'){
  if(!state.info||!state.source)throw new Error('원본 영상을 먼저 불러오세요.');
  let position=0;try{position=parseTime($(edge==='end'?'analysisEnd':'analysisStart').value);}catch{}
  $('startPickerTitle').textContent=edge==='end'?'영상 보며 끝 위치 선택':'영상 보며 시작 위치 선택';
  $('applyPickerStart').classList.toggle('primary',edge==='start');$('applyPickerEnd').classList.toggle('primary',edge==='end');
  sourcePicker={path:state.source,duration:state.info.duration,revision:0,position:0,ready:false,loading:false};
  $('pickerSource').textContent=state.source;
  $('pickerSeek').max=Math.max(0,state.info.duration-.1);
  $('pickerDuration').textContent=timeString(state.info.duration).split('.')[0];
  $('startPickerDialog').showModal();selectPickerFrame(position,true);
}
async function playPicker(){
  const p=sourcePicker;if(!p||p.encoding)return;
  const video=$('pickerPlayer');
  p.wantPlayback=true;
  if(p.mode==='video'&&p.ready&&!video.ended&&video.currentTime<video.duration-.08){
    await video.play();pickerStatus('원하는 위치에서 멈춤을 누르고, 이동 버튼으로 조정하세요.');updatePickerControls();return;
  }
  clearTimeout(p.timer);p.timer=null;p.pending=false;p.revision++;
  const revision=p.revision,start=Math.min(p.position,Math.max(0,p.duration-1));
  p.encoding=true;p.ready=false;p.loading=true;p.mode='preparing-video';
  $('pickerPlayer').pause();pickerPosition(p,start);
  $('pickerLoading').textContent='이 위치부터 재생할 영상을 준비하고 있습니다…';$('pickerLoading').classList.remove('hidden');updatePickerControls();
  try{
    const r=await api('/api/preview',{path:p.path,start,duration:Math.max(1,Math.min(20,p.duration-start))});
    if(!pickerCurrent(p,revision))return;
    p.offset=r.start;p.mode='video';p.videoRevision=revision;p.autoplay=p.wantPlayback;
    $('pickerPlayer').src=r.url;$('pickerPlayer').load();
    $('pickerFrame').classList.add('hidden');$('pickerPlayer').classList.remove('hidden');
    pickerStatus('재생 화면을 확인한 뒤, 원하는 순간을 시작 또는 끝으로 적용하세요.');
  }catch(e){
    if(pickerCurrent(p,revision)){p.loading=false;$('pickerLoading').textContent='재생할 영상을 준비하지 못했습니다.';pickerStatus(e.message,true);}
  }finally{p.encoding=false;if(pickerCurrent(p))updatePickerControls();}
}
function currentPickerPosition(p=sourcePicker){return p.mode==='video'&&p.ready?p.offset+$('pickerPlayer').currentTime:p.position;}
function pausePicker(){
  const p=sourcePicker;if(!p)return;
  const position=currentPickerPosition(p);p.wantPlayback=false;p.autoplay=false;$('pickerPlayer').pause();
  pickerPosition(p,position);pickerStatus('이 위치에서 멈췄습니다. 이동 버튼으로 더 조정할 수 있습니다.');updatePickerControls();
}
function movePicker(seconds){
  const p=sourcePicker;if(!p)return;
  const time=Math.min(Math.max(0,currentPickerPosition(p)+seconds),Math.max(0,p.duration-.1));
  const video=$('pickerPlayer'),relative=time-p.offset;
  if(p.mode==='video'&&p.ready&&Number.isFinite(video.duration)&&relative>=0&&relative<video.duration-.01){
    pausePicker();pickerPosition(p,time);
    if(Math.abs(video.currentTime-relative)<.0001)return;
    p.ready=false;p.loading=true;video.currentTime=relative;updatePickerControls();
  }else selectPickerFrame(time,true);
}
action('openStartPicker',()=>openRangePicker('start'));
action('openEndPicker',()=>openRangePicker('end'));
action('pickerBack',()=>movePicker(-10));
action('pickerBack5',()=>movePicker(-5));
action('pickerBack1',()=>movePicker(-1));
action('pickerForward1',()=>movePicker(1));
action('pickerForward5',()=>movePicker(5));
action('pickerForward',()=>movePicker(10));
action('pickerGo',()=>selectPickerFrame(parseTime($('pickerTime').value),true));
action('pickerPlay',playPicker);
action('pickerPause',pausePicker);
function applyPickerPosition(edge){
  const p=sourcePicker;
  if(!p?.ready||p.loading||p.path!==state.source||busy())throw new Error('선택한 화면을 불러온 뒤 적용하세요.');
  const position=p.mode==='video'?Math.min(p.duration,p.offset+$('pickerPlayer').currentTime):p.position;
  const field=edge==='end'?'analysisEnd':'analysisStart';
  $(field).value=timeString(position);
  if(edge==='end'){$('analysisDuration').value='custom';updateRangeHint();}else applyRangePreset();
  $('startPickerDialog').close();$(field).focus();
  toast(`탐색 ${edge==='end'?'끝':'시작'}을 ${timeString(position)}로 지정했습니다.`);
}
action('applyPickerStart',()=>applyPickerPosition('start'));
action('applyPickerEnd',()=>applyPickerPosition('end'));
$('analysisStart').oninput=()=>{cancelPersonGuess();applyRangePreset();updateButtons();};
$('analysisEnd').oninput=()=>{cancelPersonGuess();$('analysisDuration').value='custom';updateRangeHint();updateButtons();};
$('analysisDuration').onchange=()=>{cancelPersonGuess();applyRangePreset();updateButtons();};
$('pickerSeek').oninput=()=>selectPickerFrame(Number($('pickerSeek').value));
$('pickerTime').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();try{selectPickerFrame(parseTime(e.target.value),true);}catch(err){pickerStatus(err.message,true);}}};
$('pickerPlayer').onloadeddata=()=>{
  const p=sourcePicker;if(!p||!pickerCurrent(p,p.videoRevision)||p.mode!=='video')return;
  p.loading=false;p.ready=true;$('pickerLoading').classList.add('hidden');updatePickerControls();
  if(p.autoplay){p.autoplay=false;$('pickerPlayer').play().catch(()=>{if(pickerCurrent(p))pickerStatus('영상의 재생 버튼을 눌러 확인하세요.');});}
};
$('pickerPlayer').ontimeupdate=()=>{
  const p=sourcePicker;if(p?.mode==='video'&&p.ready)pickerPosition(p,p.offset+$('pickerPlayer').currentTime);
};
$('pickerPlayer').onseeked=()=>{
  const p=sourcePicker;if(p?.mode!=='video'||!pickerCurrent(p,p.videoRevision))return;
  p.loading=false;p.ready=true;pickerPosition(p,p.offset+$('pickerPlayer').currentTime);updatePickerControls();
};
['play','pause','ended'].forEach(event=>$('pickerPlayer').addEventListener(event,updatePickerControls));
$('pickerPlayer').onerror=()=>{
  const p=sourcePicker;if(p?.mode!=='video'||!$('pickerPlayer').getAttribute('src'))return;
  p.ready=false;p.loading=false;$('pickerLoading').textContent='미리보기를 재생하지 못했습니다.';
  $('pickerLoading').classList.remove('hidden');pickerStatus('시간 막대를 옮겨 다시 시도하세요.',true);updatePickerControls();
};
$('startPickerDialog').addEventListener('close',()=>{
  const p=sourcePicker;sourcePicker=null;
  if(p){p.revision++;clearTimeout(p.timer);if(p.frameUrl)URL.revokeObjectURL(p.frameUrl);}
  $('pickerPlayer').pause();$('pickerPlayer').removeAttribute('src');$('pickerPlayer').load();$('pickerFrame').removeAttribute('src');
});
function queuePersonOptions(value='auto'){
  return `<option value="auto" ${value==='auto'?'selected':''}>자동 추정 · 불확실하면 확인 대기</option>`+state.profiles.map(p=>`<option value="${esc(p.id)}" ${p.id===value?'selected':''}>${esc(p.name)}</option>`).join('');
}
function updateQueueButtons(){
  const supported=Boolean(state.queueSupported),q=state.queue||{items:[]},active=Boolean(q.active);
  const profileKey=state.profiles.map(p=>p.id+p.name).join('|');
  if(state.queueProfileKey!==profileKey){const selected=$('queuePerson').value||'auto';$('queuePerson').innerHTML=queuePersonOptions(selected);state.queueProfileKey=profileKey;}
  $('browseQueue').disabled=!supported||Boolean(state.queueAdding);
  $('queueAddPaths').disabled=!supported||Boolean(state.queueAdding);
  $('queueAddCurrent').disabled=!supported||$('queueAddMode').value==='joined'||Boolean(state.queueAdding)||!state.info||!state.source||$('sourcePath').value.trim()!==state.source||Boolean(state.pendingReview);
  $('queueStart').disabled=!supported||!state.queueExplicitSupported||Boolean(state.guessing)||q.running||!q.items.some(x=>x.requested&&['waiting','paused'].includes(x.status));
  $('queueStart').textContent=q.running?'요청한 영상 탐색 중':'요청한 탐색 재개';
  $('queuePause').disabled=!supported||!q.running;
  $('queueStop').disabled=!supported||(!q.running&&!active);
  $('queuePerson').disabled=!supported||Boolean(state.queueAdding);
  $('queueRange').disabled=!supported||Boolean(state.queueAdding);
}
function renderQueue(q){
  const before=queueProcessing();state.queue=q;
  const processing=queueProcessing(),items=q.items;
  $('queueCount').textContent=items.length;
  const done=items.filter(x=>x.status==='complete').length,attention=items.filter(x=>['needs_person','error','cancelled'].includes(x.status)).length;
  const requested=items.filter(x=>x.requested).length,idle=items.filter(x=>!x.requested&&['waiting','paused'].includes(x.status)).length;
  $('queueStatus').textContent=!state.queueSupported?'현재 작업이 끝난 뒤 프로그램을 다시 실행하면 대기열을 사용할 수 있습니다.':!state.queueExplicitSupported?'현재 작업을 마친 뒤 작업실을 다시 실행하면 영상별 탐색 버튼을 사용할 수 있습니다.':!items.length?'영상을 추가한 뒤, 작업할 영상의 탐색 버튼을 누르세요.':`${items.length}개 중 ${done}개 완료 · 탐색 요청 ${requested}개 · 대기 ${idle}개${attention?` · 확인 필요 ${attention}개`:''} · ${q.running?'요청한 영상만 순서대로 처리합니다.':q.active?'현재 작업을 마친 뒤 멈춥니다.':'탐색을 누르지 않은 영상은 그대로 대기합니다.'}`;
  if(!document.activeElement?.closest('#queueRows select')){
    const labels={waiting:'대기',launching:'준비 중',guessing:'인물 추정 중',running:'탐색 중',paused:'중간 저장됨',complete:'완료',needs_person:'인물 선택 필요',error:'오류',cancelled:'중지'};
    $('queueRows').innerHTML=items.map((item,index)=>{
      const locked=['running','guessing','launching'].includes(item.status),complete=item.status==='complete';
      const pathName=item.path.split(/[\\/]/).pop(),range=item.range_mode==='full'?'원본 전체':`${timeString(item.options.start)} ~ ${timeString(item.options.end)}`;
      const canScan=state.queueExplicitSupported&&['waiting','paused'].includes(item.status);
      const scanButtons=canScan?`${!item.requested||!q.running?`<button class="queue-scan" data-queue-action="scan" data-queue-id="${item.id}" aria-label="${index+1}번 영상 ${item.status==='paused'?'이어서 탐색':'탐색'}">${item.status==='paused'?'이어서 탐색':'탐색'}</button>`:'<span class="queue-requested">탐색 요청됨</span>'}${item.requested?`<button data-queue-action="unrequest" data-queue-id="${item.id}">탐색 대기 취소</button>`:''}`:'';
      const statusLabel=item.requested&&item.status==='waiting'?'탐색 대기':labels[item.status]||item.status;
      return `<article class="queue-row" data-queue-row="${item.id}"><span class="queue-number">${index+1}</span><div class="queue-file"><strong>${esc(pathName)}</strong><small>${esc(item.path)}</small><small>${esc(range)} · ${esc(item.person)} · <b class="queue-state ${complete?'done':''}">${esc(statusLabel)}</b>${complete?` · ${item.count||0}개 구간`:''}</small>${['running','launching'].includes(item.status)?`<progress max="100" value="${Number(item.progress)||0}"></progress>`:''}<p>${esc(complete?'탐색 완료 · 결과 보관됨':item.message||'')}</p>${item.status==='needs_person'?`<div class="queue-candidate-buttons">${(item.candidates||[]).map(c=>`<button data-queue-choose="${esc(c.id)}" data-queue-id="${item.id}">${esc(c.name)} 선택</button>`).join('')}</div><p>후보가 맞지 않으면 오른쪽 ‘대상 인물’에서 직접 고르세요. 선택한 뒤 이 영상의 탐색 버튼을 누르세요.</p>`:''}</div><label class="queue-person">대상 인물<select data-queue-person="${item.id}" aria-label="${index+1}번 대기열 대상 인물" ${locked||complete?'disabled':''}>${queuePersonOptions(item.profile)}</select></label><div class="queue-row-actions">${scanButtons}${complete?`<button data-queue-open="${item.job_id}" ${processing||state.job?.status==='running'?'disabled':''}>결과 열기 · ${item.count||0}개</button>`:''}${['error','needs_person','cancelled'].includes(item.status)?`<button data-queue-action="retry" data-queue-id="${item.id}">다시 대기</button>`:''}${!locked?`<button data-queue-action="up" data-queue-id="${item.id}" aria-label="${index+1}번 영상 위로" ${index===0?'disabled':''}>↑</button><button data-queue-action="down" data-queue-id="${item.id}" aria-label="${index+1}번 영상 아래로" ${index===items.length-1?'disabled':''}>↓</button><button data-queue-action="remove" data-queue-id="${item.id}" class="quiet">목록에서 제외</button>`:''}</div></article>`;
    }).join('');
    $('queueRows').querySelectorAll('[data-queue-person]').forEach(el=>el.onchange=async()=>{try{renderQueue(await api('/api/queue/item',{id:el.dataset.queuePerson,command:'person',profile:el.value}));}catch(e){toast(e.message,true);}});
    $('queueRows').querySelectorAll('[data-queue-choose]').forEach(el=>el.onclick=async()=>{el.disabled=true;try{renderQueue(await api('/api/queue/item',{id:el.dataset.queueId,command:'person',profile:el.dataset.queueChoose}));toast('대상 인물을 지정했습니다. 이 영상의 탐색 버튼을 누르세요.');}catch(e){toast(e.message,true);el.disabled=false;}});
    $('queueRows').querySelectorAll('[data-queue-action]').forEach(el=>el.onclick=async()=>{el.disabled=true;try{if(el.dataset.queueAction==='scan')await flushDrafts();renderQueue(await api('/api/queue/item',{id:el.dataset.queueId,command:el.dataset.queueAction}));}catch(e){toast(e.message,true);el.disabled=false;}});
    $('queueRows').querySelectorAll('[data-queue-open]').forEach(el=>el.onclick=async()=>{try{await openQueueResult(el.dataset.queueOpen);}catch(e){toast(e.message,true);}});
  }
  if(before!==processing)renderSegments();
  updateButtons();
}
async function addQueuePaths(paths){
  if($('queueAddMode').value==='joined'){openJoinDialog(paths);return;}
  if(!paths.length)throw new Error('대기열에 넣을 영상 파일을 선택하세요.');
  const settings={analysis_mode:$('analysisMode').value,...paddingValues()};
  if($('queueRange').value==='current'){
    settings.start=parseTime($('analysisStart').value);settings.end=parseTime($('analysisEnd').value);
    if(settings.end-settings.start<2)throw new Error('탐색 시작·끝을 2초 이상 간격으로 지정하세요.');
  }
  state.queueAdding=true;updateButtons();updateQueueBrowse();
  try{
    await flushThresholdChanges();
    if(Object.keys(thresholdPending).length)throw new Error('인물별 일치 기준을 저장하지 못했습니다. 연결이 복구된 뒤 다시 추가하세요.');
    const result=await api('/api/queue/add',{paths,profile:$('queuePerson').value,range_mode:$('queueRange').value,settings});
    renderQueue(result.queue);toast(`${result.added}개 영상을 대기열에 추가했습니다.${result.skipped?` 중복 ${result.skipped}개는 건너뛰었습니다.`:''}`);
    return result;
  }finally{state.queueAdding=false;updateButtons();updateQueueBrowse();}
}
async function openQueueResult(id){
  if(busy())throw new Error('대기열 탐색이 끝나거나 일시정지한 뒤 결과를 열어 주세요.');
  state.restoringReview=true;updateButtons();
  try{
    await flushDrafts();
    const job=await api('/api/job?'+new URLSearchParams({id}));
    const info=await api('/api/metadata?'+new URLSearchParams({path:job.payload.path,allow_unavailable:'1'}));
    if(busy())throw new Error('다른 탐색이 시작됐습니다. 작업이 끝난 뒤 결과를 다시 열어 주세요.');
    if(job.info.bytes!==info.bytes)throw new Error('원본 파일 크기가 달라졌습니다. 보관된 결과는 유지했습니다.');
    state.loadedJob=id;restoreAnalysis({...job,info});renderJob({...job,info});
    $('reviewSaveStatus').scrollIntoView({behavior:'smooth',block:'center'});
    toast(`${job.person} · ${state.segments.length}개 구간을 열었습니다. 확인 후 ‘선택 구간 저장’을 누르세요.`);
  }finally{state.restoringReview=false;updateButtons();}
}
function updateQueueBrowse(){
  const isQueue=state.browseTarget==='queue';
  $('queueBrowseFooter').classList.toggle('hidden',!isQueue);
  const files=(state.queueBrowseEntries||[]).filter(x=>!x.directory),selected=state.queueBrowseSelection||new Map();
  $('queueSelectedCount').textContent=`${selected.size}개 선택 · 폴더를 이동해 더 고를 수 있습니다.`;
  $('queueAddSelected').disabled=!selected.size||Boolean(state.queueAdding)||Boolean(state.browseBusy);
  $('queueBrowseMode').value=$('queueAddMode').value;
  $('queueAddSelected').textContent=$('queueAddMode').value==='joined'?'선택 파일 연결 순서 확인':'선택 영상 대기열에 추가';
  $('queueSelectFolder').checked=files.length>0&&files.every(x=>selected.has(x.path));
}
function setupQueue(r){
  state.queueSupported=Boolean(r.features?.analysis_queue);
  state.queueExplicitSupported=Boolean(r.features?.queue_explicit_start);
  const selected=$('queuePerson').value||'auto';$('queuePerson').innerHTML=queuePersonOptions(selected);
  renderQueue(r.queue||{running:false,active:null,items:[]});
  if(state.queueBound)return;
  state.queueBound=true;
  action('browseQueue',()=>openBrowse('queue'));
  action('queueAddCurrent',async()=>{requireSource();await addQueuePaths([state.source]);});
  action('queueAddPaths',async()=>{const paths=$('queuePaths').value.split(/\r?\n/).map(p=>p.trim()).filter(Boolean);await addQueuePaths(paths);$('queuePaths').value='';});
  action('queueAddSelected',async()=>{const paths=[...state.queueBrowseSelection.keys()];if($('queueAddMode').value==='joined'){$('browseDialog').close();openJoinDialog(paths);}else{await addQueuePaths(paths);$('browseDialog').close();}});
  $('queueBrowseMode').onchange=()=>{$('queueAddMode').value=$('queueBrowseMode').value;updateQueueBrowse();updateQueueButtons();};
  $('queueAddMode').onchange=()=>{updateQueueBrowse();updateQueueButtons();};
  for(const [id,command] of [['queueStart','start'],['queuePause','pause'],['queueStop','stop']])action(id,async()=>{await flushDrafts();renderQueue(await api('/api/queue/control',{command}));});
  $('queueSelectFolder').onchange=()=>{
    const checked=$('queueSelectFolder').checked;
    for(const file of (state.queueBrowseEntries||[]).filter(x=>!x.directory)){
      if(checked)state.queueBrowseSelection.set(file.path,true);else state.queueBrowseSelection.delete(file.path);
    }
    $('browseEntries').querySelectorAll('[data-queue-file]').forEach(el=>el.checked=state.queueBrowseSelection.has(state.queueBrowseEntries[Number(el.dataset.queueFile)].path));
    updateQueueBrowse();
  };
  const poll=async()=>{
    try{
      if(state.queueSupported){const wasRunning=queueProcessing();renderQueue(await api('/api/queue'));if(wasRunning&&!queueProcessing()){const fresh=await api('/api/state');renderHistory(fresh.jobs);}}
    }catch{$('queueStatus').textContent='대기열 서버에 다시 연결하고 있습니다. 저장된 목록은 유지됩니다.';}
    if(!state.closed)state.queuePoll=setTimeout(poll,3000);
  };
  state.queuePoll=setTimeout(poll,3000);
}
async function init(){
  const r=await api('/api/state');state.token=r.token;state.people=r.people;state.profiles=r.profiles;
  state.thresholds=r.thresholds||{};state.recentPeople=r.recent_people||{};
  state.exportNumberSupported=Boolean(r.features?.export_start_number);
  state.exportNameSupported=Boolean(r.features?.export_filename_prefix);
  state.exportConflictsSupported=Boolean(r.features?.export_conflicts);
  state.editLearningSupported=Boolean(r.features?.edit_learning);
  state.joinedSourceSupported=Boolean(r.features?.joined_source);
  state.reviewPersistenceSupported=Boolean(r.features?.review_persistence);state.rememberedReview=r.last_review||null;
  state.paddingPreferencesSupported=Boolean(r.features?.padding_preferences);restorePaddingPreferences(r.padding,r.padding_saved!==false);
  setupQueue(r);
  state.guessSupported=Boolean(r.features?.person_guess);
  try{$('autoGuessPerson').checked=localStorage.getItem('tv-cutter-auto-guess')!=='false';}catch{}
  if(!state.guessSupported)guessStatus('현재 작업이 끝난 뒤 프로그램을 다시 실행하면 인물 자동 추정을 사용할 수 있습니다.');
  state.archiveRoots=r.archive_roots||[];state.nativeFolderPicker=Boolean(r.native_folder_picker);restorePendingThresholds();
  const latest=Object.entries(state.recentPeople).sort((a,b)=>b[1]-a[1]).find(([name])=>state.people.some(p=>p.name===name));
  if(latest)state.person=latest[0];
  $('sourcePath').value='';$('outputPath').value=r.default_output;state.savedOutput=r.default_output;
  try{const pending=localStorage.getItem('tv-cutter-output-pending');if(pending!==null){$('outputPath').value=pending;outputFolderEdited();}}catch{}
  $('modelStatus').textContent=r.ready?'● 로컬 분석 엔진 준비됨':'분석 모델 설치 필요';
  state.performanceSupported=Boolean(r.background_policy&&'ffmpeg_threads' in r.background_policy);
  if(state.performanceSupported)renderPerformance(r.background_policy);
  else $('resourceHint').textContent='현재 작업은 부하 제한 상태로 계속 진행합니다. 처리 속도 선택은 이 작업이 끝난 뒤 프로그램을 다시 실행하면 사용할 수 있습니다.';
  $('browseRoots').innerHTML=r.roots.map(p=>`<button data-root="${esc(p)}">${esc(p.startsWith('K:')?'프로그램 폴더':p)}</button>`).join('');
  $('browseRoots').querySelectorAll('button').forEach(b=>b.onclick=()=>{$('browseSearch').value='';browse(b.dataset.root).catch(browseError);});
  renderPeople();renderTarget();renderHistory(r.jobs);
  $('sourceInfo').textContent='영상 파일을 선택해 주세요.';
  await findStoredReview(r.jobs,r.last_review);
  const running=r.jobs.find(j=>j.status==='running'&&!j.payload?.queue_entry);if(running)await watchJob(running.id);
}
restorePaddingPreferences();resetAnalysisDefaults();
async function connectInitially(){
  try{await init();}
  catch{$('modelStatus').textContent='서버에 다시 연결 중…';state.initRetry=setTimeout(connectInitially,3000);}
}
connectInitially();

// Keep the same video element playing while the segment list scrolls underneath it.
(()=>{
  function setupFloatingPreview(){
    const monitor=document.querySelector('.monitor-card'),player=$('player'),image=$('frameImage');
    if(!monitor)return;
    const slot=document.createElement('div');slot.className='monitor-slot';
    monitor.before(slot);slot.append(monitor);
    const tools=document.createElement('div');tools.className='monitor-pin-controls';
    tools.innerHTML='<span class="monitor-pin-status">왼쪽 상단 고정</span><label title="스크롤할 때 왼쪽 상단에 작은 플레이어 표시"><input id="floatingPreviewEnabled" type="checkbox" aria-label="스크롤 시 작은 플레이어 표시" checked>작은 플레이어</label><label><span class="monitor-size-label">크기</span><select id="floatingPreviewSize" aria-label="고정 플레이어 크기"><option value="50">50%</option><option value="100">100%</option></select></label><button id="returnToPreview" type="button" title="영상의 원래 위치로 이동">원래 위치 ↥</button>';
    monitor.querySelector('.monitor-label').append(tools);
    const enabled=$('floatingPreviewEnabled'),size=$('floatingPreviewSize'),back=$('returnToPreview');
    try{size.value=localStorage.getItem('tv-cutter-floating-size')==='100'?'100':'50';}catch{}
    try{enabled.checked=localStorage.getItem('tv-cutter-floating-enabled')!=='false';}catch{}
    let floating=false,normalHeight=0,normalWidth=0,scheduled=false;
    function update(){
      scheduled=false;
      const box=slot.getBoundingClientRect();
      const hasPreview=Boolean(player.getAttribute('src')||(image.getAttribute('src')&&!image.classList.contains('hidden')));
      const shouldFloat=enabled.checked&&hasPreview&&box.top<12&&!document.fullscreenElement;
      if(!floating){normalHeight=monitor.getBoundingClientRect().height;normalWidth=box.width;}
      if(shouldFloat){
        // The reserved space prevents scrolling jumps when the monitor leaves the grid.
        if(!floating){slot.style.height=normalHeight+'px';monitor.classList.add('monitor-floating');floating=true;}
        const workbench=slot.closest('.editor-stage'),timeline=$('timelineEditor');
        if(workbench&&timeline&&window.innerWidth>680){
          const rowHeight=workbench.getBoundingClientRect().height-timeline.getBoundingClientRect().height-parseFloat(getComputedStyle(workbench).rowGap);
          normalHeight=Math.max(0,rowHeight);normalWidth=box.width;slot.style.height=normalHeight+'px';
        }else if(box.width!==normalWidth){
          // Account for a resized editor without temporarily moving/reloading the video.
          const chromeHeight=normalHeight-normalWidth*9/16;
          normalHeight=Math.max(0,box.width*9/16+chromeHeight);normalWidth=box.width;
          slot.style.height=normalHeight+'px';
        }
        const available=Math.max(0,Math.min(window.innerWidth-24,(window.innerHeight-140)*16/9));
        const desired=box.width*Number(size.value)/100;
        const width=Math.min(available,Math.max(Math.min(280,available),desired));
        if(monitor.style.width!==width+'px')monitor.style.width=width+'px';
      }else if(floating){
        monitor.classList.remove('monitor-floating');monitor.style.width='';slot.style.height='';floating=false;
      }
      monitor.classList.toggle('monitor-is-floating',floating);
      size.disabled=!enabled.checked;
      back.hidden=!floating;
    }
    function schedule(){if(!scheduled){scheduled=true;requestAnimationFrame(update);}}
    size.onchange=()=>{try{localStorage.setItem('tv-cutter-floating-size',size.value);}catch{}schedule();};
    enabled.onchange=()=>{try{localStorage.setItem('tv-cutter-floating-enabled',String(enabled.checked));}catch{}update();};
    back.onclick=()=>{slot.scrollIntoView({behavior:'smooth',block:'start'});};
    window.addEventListener('scroll',schedule,{passive:true});
    window.addEventListener('resize',schedule,{passive:true});
    document.addEventListener('fullscreenchange',schedule);
    const resize=new ResizeObserver(schedule);resize.observe(slot);resize.observe(monitor);
    const media=new MutationObserver(schedule);
    media.observe(player,{attributes:true,attributeFilter:['src']});
    media.observe(image,{attributes:true,attributeFilter:['src','class']});
    update();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',setupFloatingPreview,{once:true});
  else setupFloatingPreview();
})();
