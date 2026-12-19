/* Timeline editing uses the existing segment draft/export path. Recognition is unchanged. */
(()=>{
  'use strict';
  const M=TimelineModel;
  const style=document.createElement('link');style.rel='stylesheet';style.href='/timeline.css';document.head.append(style);
  const card=document.createElement('section');card.id='timelineEditor';card.className='card timeline-card';card.setAttribute('aria-label','영상과 음성 타임라인 편집');
  card.innerHTML=`<div class="timeline-title"><div><h2>영상 · 음성 타임라인</h2><p id="tlSource" class="timeline-source">원본 영상을 선택해 주세요.</p></div><span id="tlFps" class="timeline-badge">— fps</span></div>
    <div class="timeline-toolbar edit-actions" role="group" aria-label="구간 편집 도구">
      <button id="tlPrev" title="이전 편집 포인트로 이동">◀ Prev</button><button id="tlNext" title="다음 편집 포인트로 이동">Next ▶</button>
      <span class="separator"></span><button id="tlCut" class="primary" title="분할 포인트 추가 · 제외된 위치에서는 다음 포인트까지 포함">Cut · 포인트</button><button id="tlInclude" title="현재 위치부터 다음 포인트까지 포함">Include · 포함</button><button id="tlSplit" title="현재 포함·제외 상태를 유지하고 편집 포인트 추가">Split · 나누기</button>
      <button id="tlExclude" title="현재 위치부터 다음 포인트까지 제외">Exclude · 제외</button><button id="tlDelete" class="danger" title="재생 위치를 유지하며 현재 또는 바로 앞 포인트 삭제 · 연속 삭제 가능">Delete · 포인트</button><button id="tlClear" class="danger">Clear All</button>
      <button id="tlUndo" title="마지막 구간 수정 되돌리기">↶ Undo</button><button id="tlRedo" title="되돌린 구간 수정 다시 적용">↷ Redo</button>
    </div>
    <div id="tlOverview" class="timeline-overview" role="slider" tabindex="0" aria-label="원본 전체 위치" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"></div>
    <div id="tlScale" class="timeline-scale"></div>
    <div class="timeline-row"><div class="timeline-track-label">영상<small>저장 구간</small></div><div id="tlVideo" class="timeline-track" role="group" tabindex="0" aria-label="영상 편집 구간"></div></div>
    <div class="timeline-row"><div class="timeline-track-label">소리<small>크기 · 음악 포함</small></div><div id="tlAudio" class="timeline-track audio" role="slider" tabindex="0" aria-label="소리 막대의 원본 위치"><canvas id="tlWave" class="timeline-wave"></canvas><div class="timeline-cursor"></div></div></div>
    <div class="timeline-row"><div class="timeline-track-label">목소리<small id="tlPerson">인식 결과</small></div><div id="tlVoice" class="timeline-track voice" role="slider" tabindex="0" aria-label="인물 목소리 인식 구간"></div></div>
    <div class="timeline-legend"><span><i class="wave"></i>실제 소리 크기</span><span><i></i>대상 인물</span><span><i class="foreign"></i>다른 화자</span><span><i class="unknown"></i>불확실</span></div>
    <input id="tlScroll" class="timeline-nav-slider" type="range" aria-label="확대한 타임라인 좌우 이동" min="0" max="0" step="0.001" value="0">
    <div class="timeline-options"><label>표시 범위 <select id="tlZoom"><option value="5">5초</option><option value="15">15초</option><option value="30">30초</option><option value="60" selected>1분</option><option value="120">2분</option><option value="full">영상 전체</option></select><button id="tlFit" class="quiet">선택 구간 확대</button></label><button id="tlReadAudio" class="quiet">소리 막대 다시 읽기</button></div>
    <div class="timeline-toolbar edit-playback" role="group" aria-label="타임라인 재생과 위치 이동"><button id="tlBack60" title="60초(1분) 이전으로">−60초</button><button id="tlBack10" title="10초 이전으로">−10초</button><button id="tlBackFrame">−1프레임</button><button id="tlBackHalf">−0.5초</button><button id="tlBack1">−1초</button><button id="tlPlay">▶ 재생</button><button id="tlPause">Ⅱ 멈춤</button><button id="tlForward1">＋1초</button><button id="tlForwardHalf">＋0.5초</button><button id="tlForwardFrame">＋1프레임</button><button id="tlForward10" title="10초 이후로">＋10초</button><button id="tlForward60" title="60초(1분) 이후로">＋60초</button><output id="tlPosition" class="timeline-position">00:00:00.000</output></div>
    <div class="timeline-fields"><label>시작 · In<input id="tlIn" aria-label="타임라인 구간 시작" value="00:00:00.000"></label><button id="tlSetIn">현재 위치 → 시작</button><label>끝 · Out<input id="tlOut" aria-label="타임라인 구간 끝" value="00:00:00.000"></label><button id="tlSetOut">현재 위치 → 끝</button><button id="tlNew">＋ 새 구간 지정</button></div>
    <div class="timeline-fields"><label>유지할 음성 시작<input id="tlAudioIn" aria-label="타임라인 음성 시작" value="00:00:00.000"></label><button id="tlSetAudioIn">현재 위치 → 음성 시작</button><label>유지할 음성 끝<input id="tlAudioOut" aria-label="타임라인 음성 끝" value="00:00:00.000"></label><button id="tlSetAudioOut">현재 위치 → 음성 끝</button><button id="tlAudioApply">음성 범위 적용</button></div>
    <div class="timeline-show-preview"><label><input id="tlAutoPreview" type="checkbox" checked>막대를 누르면 해당 화면 확인</label><span id="tlActive" class="hint"></span></div>
    <p id="tlStatus" class="timeline-status" role="status" aria-live="polite">영상 막대를 누르면 구간을 선택할 수 있습니다.</p>
    <p class="timeline-help">Cut·Include는 현재 위치부터 다음 포인트까지 포함하고, Exclude는 제외합니다. Delete는 재생 위치를 그대로 두고 현재 또는 바로 앞 포인트를 지웁니다. 앞의 상태는 다음 포인트까지 이어집니다. MOVE는 현재 포인트 자체를 1프레임씩 옮깁니다. 시작·끝 입력은 범위 적용 버튼으로 반영합니다. 미리보기는 원본 소리이며, 지정한 음성 범위 밖은 정확히 자르기로 저장할 때 무음 처리됩니다.</p>`;
  document.querySelector('.monitor-card').after(card);
  // Move existing controls, preserving their IDs and handlers. The tracks stay
  // immediately below the preview; setup and batch work live below the editor.
  const workspace=document.querySelector('.workspace'),editor=document.querySelector('.editor'),settings=document.querySelector('.settings');
  const sourceGroup=document.createElement('div');sourceGroup.className='editor-source';editor.prepend(sourceGroup);
  const sourcePanel=document.createElement('details');sourcePanel.id='tlSourcePanel';sourcePanel.className='editor-source-panel';sourcePanel.open=true;
  sourcePanel.innerHTML='<summary><strong>원본 선택 · 변경</strong><span id="tlSourceSummary">영상 파일을 선택해 주세요.</span></summary>';
  sourcePanel.append(editor.querySelector('.source-card'));sourceGroup.append(sourcePanel,editor.querySelector('#savedReview'));
  const joinedSources=document.createElement('details');joinedSources.id='tlJoinedSources';joinedSources.className='joined-source-list hidden';sourceGroup.querySelector('.source-card').append(joinedSources);
  const stage=document.createElement('div');stage.className='editor-stage';stage.append(editor.querySelector('.monitor-card'));sourceGroup.after(stage);
  const tools=document.createElement('section');tools.id='editingTools';tools.className='card editing-tools';tools.setAttribute('aria-label','영상 보며 편집');
  tools.innerHTML='<div class="editing-tools-title"><h2>편집 도구</h2></div><div class="edit-play-line" role="group" aria-label="재생과 멈춤"></div><div class="edit-file-ends" role="group" aria-label="원본의 처음과 끝"><button id="tlFirst" title="원본의 처음으로 이동">⏮ 처음으로</button><button id="tlLast" title="원본의 끝으로 이동">끝으로 ⏭</button></div><div class="edit-seek-grid" role="group" aria-label="프레임과 초 단위 이동"></div><div class="edit-neighbors" role="group" aria-label="이전 다음 포인트"></div><div class="edit-point-move" role="group" aria-label="선택한 포인트를 1프레임 이동"><button id="tlMoveBack" title="현재 포인트를 1프레임 앞으로 이동">〈 MOVE</button><button id="tlMoveForward" title="현재 포인트를 1프레임 뒤로 이동">MOVE 〉</button></div>';
  stage.append(tools);
  stage.append(card);
  const relocate=(selector,parent)=>parent.append(card.querySelector(selector));
  for(const id of ['tlPlay','tlPause','tlPosition'])relocate('#'+id,tools.querySelector('.edit-play-line'));
  const reviewPlay=document.createElement('div');reviewPlay.className='edit-review-play';reviewPlay.setAttribute('role','group');reviewPlay.setAttribute('aria-label','선택 구간 바로 확인');
  reviewPlay.innerHTML='<button id="tlPlaySelected">▶ 선택 구간 재생</button><button id="tlReviewStart">시작 확인</button><button id="tlReviewEnd">끝 확인</button><span id="tlReviewRange">영상 막대에서 확인할 구간을 선택하세요.</span>';
  tools.querySelector('.edit-play-line').after(reviewPlay);
  const saveName=document.createElement('div');saveName.className='edit-save-name';
  saveName.append(exportNameLabel,$('exportStartNumber').closest('label'));reviewPlay.after(saveName);
  const saveNameNote=document.createElement('p');saveNameNote.className='hint';saveNameNote.textContent='저장 파일명과 시작 번호는 플레이어 오른쪽 편집 도구에서 지정합니다.';
  $('outputPath').closest('.card').querySelector('h2').after(saveNameNote);
  for(const id of ['tlBack60','tlBack10','tlBack1','tlBackHalf','tlBackFrame','tlForward60','tlForward10','tlForward1','tlForwardHalf','tlForwardFrame'])relocate('#'+id,tools.querySelector('.edit-seek-grid'));
  const keyboardHint=document.createElement('p');keyboardHint.className='edit-keyboard-hint';keyboardHint.textContent='← / → 1프레임 · Shift + ← / → 1초';tools.querySelector('.edit-seek-grid').after(keyboardHint);
  card.querySelector('.edit-playback').remove();
  for(const id of ['tlPrev','tlNext'])relocate('#'+id,tools.querySelector('.edit-neighbors'));
  const videoFields=card.querySelector('.timeline-fields');videoFields.classList.add('edit-video-fields');
  const applyRange=document.createElement('button');applyRange.id='tlApplyRange';applyRange.textContent='시작·끝 범위 적용';videoFields.append(applyRange);
  tools.append(card.querySelector('.edit-actions'));
  const rangeDetails=document.createElement('details');rangeDetails.className='edit-range-details';rangeDetails.innerHTML='<summary>시작·끝 직접 지정</summary>';rangeDetails.append(videoFields);tools.append(rangeDetails);
  const audioDetails=document.createElement('details');audioDetails.className='edit-audio-details';audioDetails.innerHTML='<summary>음성 시작·끝 조정</summary>';
  audioDetails.append(card.querySelector('.timeline-fields'));tools.append(audioDetails);
  for(const selector of ['.timeline-show-preview','#tlStatus'])relocate(selector,tools);
  tools.querySelector('.editing-tools-title').append($('tlActive'));
  const displayDetails=document.createElement('details');displayDetails.className='edit-display-details';displayDetails.innerHTML='<summary>타임라인 표시 · 설명</summary>';
  for(const selector of ['.timeline-options','.timeline-legend','.timeline-help'])displayDetails.append(card.querySelector(selector));
  tools.append(displayDetails);
  workspace.classList.add('wide-timeline');
  document.body.classList.add('wide-timeline-view');
  const peopleColumn=document.createElement('div');peopleColumn.className='people-settings';settings.prepend(peopleColumn);
  const peopleList=document.querySelector('.sidebar');peopleList.classList.add('card');peopleList.setAttribute('aria-label','인물 선택');
  peopleColumn.append(peopleList,settings.querySelector('.target-card'));
  $('analysisMode').closest('.card').classList.add('analysis-settings');
  $('outputPath').closest('.card').classList.add('export-settings');
  const queue=$('queuePanel');workspace.append(queue);
  const learning=document.createElement('details');learning.className='edit-learning';
  learning.innerHTML='<summary>내 편집 방식 학습</summary><p class="hint">앞뒤 경계를 확인한 편집을 예시로 등록합니다. 같은 인물·방송의 2개 이상 영상, 5개 이상 일관된 경계 수정이 모이면 새 자동 탐색 후보에 보정을 적용할 수 있습니다. 직접 만든 구간·분할·합치기는 자료로 보관하며, 신경망을 다시 훈련하지는 않습니다.</p><button id="tlLearnSave" class="quiet full">현재 편집을 학습 자료로 등록</button><button id="tlLearnStatus" class="quiet full">학습 현황 보기</button><button id="tlLearnApply" class="quiet full">학습한 경계 보정 적용</button><p id="tlLearnSummary" class="hint" role="status"></p>';
  $('reviewConfirmed').closest('label').after(learning);
  document.addEventListener('DOMContentLoaded',()=>{
    let scheduled=false;
    function fitWorkbench(){
      scheduled=false;
      if(window.innerWidth<=680){stage.style.removeProperty('--workbench-height');return;}
      const top=stage.getBoundingClientRect().top+window.scrollY;
      const minimum=Math.ceil(card.getBoundingClientRect().height)+260;
      const height=Math.max(minimum,window.innerHeight-top-12);
      stage.style.setProperty('--workbench-height',height+'px');
    }
    function scheduleFit(){if(!scheduled){scheduled=true;requestAnimationFrame(fitWorkbench);}}
    const resize=new ResizeObserver(scheduleFit);
    for(const element of [card,sourceGroup,document.querySelector('main>header')])resize.observe(element);
    window.addEventListener('resize',scheduleFit,{passive:true});
    scheduleFit();
  });
  const saveSettings=document.createElement('button');saveSettings.id='openSaveSettings';saveSettings.textContent='저장 설정으로 이동';saveSettings.className='quiet';
  document.querySelector('.result-actions').prepend(saveSettings);
  saveSettings.onclick=()=>$('outputPath').closest('.card').scrollIntoView({behavior:'smooth',block:'center'});
  const dialog=document.createElement('dialog');dialog.id='tlClearDialog';dialog.className='timeline-clear-dialog';dialog.setAttribute('aria-labelledby','tlClearTitle');
  dialog.innerHTML='<h2 id="tlClearTitle">모든 편집 구간을 비울까요?</h2><p>현재 목록의 구간을 모두 지웁니다. 원본 영상과 이미 저장한 파일은 유지됩니다. Undo로 되돌릴 수 있습니다.</p><div class="timeline-clear-actions"><button id="tlClearCancel" autofocus>취소</button><button id="tlClearConfirm" class="primary">전체 구간 비우기</button></div>';
  document.body.append(dialog);
  $('resetSegments').textContent='Clear All · 전체 비우기';
  if(!$('studioMuteMargins')){
    const label=document.createElement('label');label.className='check-row';label.innerHTML='<input id="studioMuteMargins" type="checkbox" checked><span>설정한 음성 범위 밖을 무음 처리 · 정확히 자르기</span>';
    $('reviewConfirmed').closest('label').before(label);
  }
  const t={key:'',path:'',id:null,position:0,start:0,span:60,active:-1,in:0,out:0,reviewClip:null,reviewPreparing:false,baseline:[],undo:[],redo:[],wave:null,waveKey:'',waveCache:new Map(),revision:0,drag:null,manualSaving:false};
  const frameCache=new Map();let frameCacheBytes=0,frameEpoch=0,frameBusy=false,framePending=false,frameDisplayedRevision=0;
  let waveTimer,frameTimer,frameRevision=0,editReplay=false;
  const info=()=>state.pendingReview?.info||state.info;
  const duration=()=>Math.max(0,info()?.duration||0);
  const fps=()=>Math.max(1,info()?.fps||30);
  const ready=()=>Boolean(state.source&&state.info&&!state.pendingReview&&!state.restoringReview&&$('sourcePath').value.trim()===state.source&&!state.closed);
  const editable=()=>ready()&&!busy()&&!state.analysisSubmitting&&!t.manualSaving;
  const say=(message,error=false)=>{$('tlStatus').textContent=message;$('tlStatus').classList.toggle('error',error);};
  const bind=(id,fn)=>$(id).onclick=async()=>{try{await fn();}catch(e){say(e.message,true);toast(e.message,true);}finally{controls();}};
  const snap=n=>Math.max(0,Math.min(duration(),Math.round(n*fps())/fps()));
  function reviewIndex(){
    const remembered=state.segments.indexOf(t.reviewClip);
    if(remembered>=0&&t.reviewClip.selected!==false)return remembered;
    const active=state.segments[t.active];if(active&&active.selected!==false)return t.active;
    // An end point belongs to the excluded region on its right. Review the
    // included clip ending here, including after MOVE adjusts that boundary.
    return state.segments.findLastIndex(s=>s.selected!==false&&Math.abs(s.end-t.position)<=.51/fps());
  }
  function showReviewClip(r=ready()){
    const review=reviewIndex(),clip=state.segments[review];
    for(const id of ['tlPlaySelected','tlReviewStart','tlReviewEnd'])$(id).disabled=!r||!clip||t.reviewPreparing;
    $('tlReviewRange').textContent=clip?`${review+1}번 · ${timeString(clip.start)} ~ ${timeString(clip.end)}`:'영상 막대에서 확인할 구간을 선택하세요.';
    $('tlPlaySelected').title=clip?`${timeString(clip.start)}부터 ${timeString(clip.end)}까지 수정된 구간 재생`:'영상 막대에서 포함 구간을 선택하세요.';
  }
  function assertEdit(){requireSource();if(!editable())throw Error('진행 중인 작업을 마친 뒤 구간을 수정하세요.');}
  function changed(){
    assertEdit();stopSegmentPlayback();$('reviewConfirmed').checked=false;state.boundary=null;
    renderSegments();saveDraft();syncFields();render();
  }
  function syncFields(){
    const s=state.segments[t.active];
    if(s){t.in=s.start;t.out=s.end;$('tlAudioIn').value=timeString(s.audio_start??s.start);$('tlAudioOut').value=timeString(s.audio_end??s.end);}
    else{$('tlAudioIn').value=timeString(0);$('tlAudioOut').value=timeString(0);}
    $('tlIn').value=timeString(t.in);$('tlOut').value=timeString(t.out);
  }
  function syncIdentity(){
    const path=state.pendingReview?.payload.path||state.source||'',id=state.pendingReview?.id||state.analysisId||null,key=path+'|'+(id||'')+'|'+(state.sourceSession||0);
    if(key===t.key)return;
    const adoptManual=path===t.path&&!t.id&&id&&t.manualSaving;
    t.key=key;t.path=path;t.id=id;
    if(adoptManual)return;
    t.reviewClip=null;t.drag=null;t.ignoreClick=false;tools.scrollTop=0;
    clearTimeout(frameTimer);frameRevision++;frameEpoch++;frameCache.clear();frameCacheBytes=0;framePending=false;clearTimeout(waveTimer);t.revision++;t.waveLoading=false;
    t.position=state.segments[0]?.start||0;t.active=state.segments.length?0:-1;t.in=state.segments[0]?.start||0;t.out=state.segments[0]?.end||0;
    t.start=Math.max(0,t.position-5);t.span=60;$('tlZoom').value='60';t.wave=null;t.waveKey='';t.waveCache.clear();t.undo=[];t.redo=[];t.baseline=M.copy(state.segments);
    $('seekTime').value=timeString(t.position);say('영상 막대를 누르면 구간을 선택할 수 있습니다.');
    $('tlLearnSummary').textContent='';
    t.baselineActive=t.active;syncFields();queueWave();
  }
  function percent(value,base=t.start,span=t.span){return 100*(value-base)/Math.max(.001,span);}
  function rect(a,b,cls,title=''){
    a=Math.max(t.start,a);b=Math.min(t.start+t.span,b);if(b<=a)return '';
    return `<div class="${cls}" data-left="${percent(a)}" data-width="${percent(b)-percent(a)}" title="${esc(title)}"></div>`;
  }
  function cursor(){return `<div class="timeline-cursor" data-left="${percent(t.position)}"></div>`;}
  function range(){return rect(t.in,t.out,'timeline-range','시작·끝 지정 범위');}
  function showSelectedPoint(point=M.pointAt(state.segments,t.position,duration(),fps())){
    const selected=Boolean(point),s=state.segments[t.active];
    $('tlOverview').classList.toggle('has-active-point',selected);
    for(const id of ['tlPosition','tlActive'])$(id).classList.toggle('point-selected',selected);
    $('tlVideo').querySelectorAll('[data-tl-point]').forEach(marker=>{
      const active=point?.time===Number(marker.dataset.tlPoint);
      marker.classList.toggle('active',active);marker.setAttribute('aria-pressed',String(active));
    });
    $('tlActive').textContent=`${selected?'포인트 선택 · ':''}${s&&s.selected!==false?'포함':'제외'}${s?.audio_muted?' · 전체 무음':''}`;
  }
  function controls(){
    const r=ready(),e=editable(),s=state.segments[t.active],point=M.pointAt(state.segments,t.position,duration(),fps());
    for(const id of ['tlFirst','tlLast','tlPlay','tlBack60','tlBack10','tlBackFrame','tlBackHalf','tlBack1','tlForward1','tlForwardHalf','tlForwardFrame','tlForward10','tlForward60'])$(id).disabled=!r;
    $('tlPrev').disabled=!r||M.neighbor(state.segments,t.position,-1,fps(),duration())===undefined;
    $('tlNext').disabled=!r||M.neighbor(state.segments,t.position,1,fps(),duration())===undefined;
    $('tlPause').disabled=!r||$('player').paused;
    showReviewClip(r);
    for(const id of ['tlNew','tlSetIn','tlSetOut','tlIn','tlOut','tlApplyRange'])$(id).disabled=!e;
    for(const id of ['tlCut','tlInclude','tlExclude','tlSplit'])$(id).disabled=!e||t.position>=duration();
    $('tlDelete').disabled=!e||M.deleteTarget(state.segments,t.position,duration(),fps())===undefined;
    for(const id of ['tlMoveBack','tlMoveForward'])$(id).disabled=!e||!point;
    for(const id of ['tlAudioIn','tlAudioOut','tlSetAudioIn','tlSetAudioOut','tlAudioApply'])$(id).disabled=!e||!s||s.selected===false;
    $('tlClear').disabled=!e||!state.segments.length;$('tlUndo').disabled=!e||!t.undo.length;$('tlRedo').disabled=!e||!t.redo.length;
    $('tlFit').disabled=!s;$('tlZoom').disabled=!duration();$('tlScroll').disabled=!duration()||t.span>=duration();
    $('tlReadAudio').disabled=!r||busy()||t.span>120||t.waveLoading;
    showSelectedPoint(point);
    for(const id of ['tlLearnSave','tlLearnStatus','tlLearnApply'])$(id).disabled=!e||!state.analysisId||!state.editLearningSupported||Boolean(t.learning);
    document.querySelectorAll('#segments tr').forEach((row,i)=>row.classList.toggle('timeline-active-row',i===t.active));
  }
  function render(){
    syncIdentity();const d=duration();t.span=Math.min(Math.max(.05,t.span),d||60);t.start=Math.max(0,Math.min(t.start,Math.max(0,d-t.span)));
    const canRead=ready()&&!busy();if(canRead&&!t.canRead)queueWave();t.canRead=canRead;
    $('tlSource').textContent=info()?.display_name||(t.path?t.path.split(/[\\/]/).pop():'원본 영상을 선택해 주세요.');
    $('tlSourceSummary').textContent=t.path?`${$('tlSource').textContent}${info()?.warning?' · 주의 사항 있음':''}`:'영상 파일을 선택해 주세요.';
    $('tlSourceSummary').title=t.path||'';
    if(ready()&&sourcePanel.dataset.loadedSource!==t.path){sourcePanel.dataset.loadedSource=t.path;sourcePanel.open=false;}
    else if(!t.path){sourcePanel.open=true;sourcePanel.dataset.loadedSource='';}
    const parts=info()?.parts||[];
    joinedSources.classList.toggle('hidden',parts.length<2);
    sourceGroup.querySelector('.source-card').classList.toggle('joined-source-card',ready()&&parts.length>1);
    if(joinedSources.dataset.source!==t.path){
      joinedSources.dataset.source=t.path;
      joinedSources.innerHTML=`<summary>연결한 파일 ${parts.length}개 · 순서와 위치 보기</summary><div>${parts.map((p,i)=>`<button data-source-start="${p.start}" title="${esc(p.path)}">${i+1}. ${esc(p.path.split(/[\\/]/).pop())} · ${timeString(p.start)} ~ ${timeString(p.end)}</button>`).join('')}</div>`;
      joinedSources.querySelectorAll('[data-source-start]').forEach(button=>button.onclick=()=>{if(ready())move(Number(button.dataset.sourceStart),{exact:true});});
    }
    $('tlFps').textContent=d?`${fps().toFixed(3)} fps · 1프레임 ${(1000/fps()).toFixed(2)}ms`:'— fps';
    $('tlPerson').textContent=state.person||'인식 결과';
    $('tlOverview').innerHTML=state.segments.map(s=>`<span class="timeline-overview-clip ${s.selected===false?'excluded':''}" data-left="${100*s.start/(d||1)}" data-width="${100*(s.end-s.start)/(d||1)}"></span>`).join('')+parts.slice(1).map((p,i)=>`<span class="timeline-source-boundary" data-left="${100*p.start/(d||1)}" title="${i+2}번 파일 시작 · ${timeString(p.start)}"></span>`).join('')+`<span class="timeline-window" data-left="${100*t.start/(d||1)}" data-width="${100*t.span/(d||1)}"></span><span class="timeline-cursor" data-left="${100*t.position/(d||1)}"></span>`;
    $('tlOverview').setAttribute('aria-valuemax',String(d));$('tlOverview').setAttribute('aria-valuenow',String(t.position));
    $('tlScale').innerHTML=Array.from({length:5},(_,i)=>`<span data-left="${i*25}">${timeString(t.start+t.span*i/4)}</span>`).join('');
    const points=M.editPoints(state.segments,duration()),currentPoint=M.pointAt(state.segments,t.position,duration(),fps());
    $('tlVideo').innerHTML=state.segments.map((s,i)=>{
      if(s.end<=t.start||s.start>=t.start+t.span)return '';
      const a=Math.max(s.start,t.start),b=Math.min(s.end,t.start+t.span);
      return `<button data-tl-segment="${i}" class="timeline-clip ${t.active===i?'active':''} ${s.selected===false?'excluded':''}" data-left="${percent(a)}" data-width="${percent(b)-percent(a)}" aria-label="${i+1}번 영상 구간 ${timeString(s.start)}부터 ${timeString(s.end)} ${s.selected===false?'저장 제외':'저장 포함'}" title="${i+1}번 · ${timeString(s.start)} ~ ${timeString(s.end)}"><span>${i+1}${s.selected===false?' 제외':''}</span>${s.start>=t.start?`<span class="timeline-handle start" data-edge="start" data-index="${i}"></span>`:''}${s.end<=t.start+t.span&&s.end<duration()?`<span class="timeline-handle end" data-edge="end" data-index="${i}"></span>`:''}</button>`;
    }).join('')+parts.slice(1).filter(p=>p.start>=t.start&&p.start<=t.start+t.span).map(p=>`<span class="timeline-source-boundary" data-left="${percent(p.start)}"></span>`).join('')+points.filter(p=>p.time>=t.start&&p.time<=t.start+t.span).map(p=>`<button class="timeline-point ${currentPoint?.time===p.time?'active':''}" data-tl-point="${p.time}" data-left="${percent(p.time)}" title="편집 포인트 · ${timeString(p.time)} · ${p.selected?'포함':'제외'}" aria-label="편집 포인트 ${timeString(p.time)} ${p.selected?'포함':'제외'}"></button>`).join('')+range()+cursor();
    $('tlVoice').innerHTML=[['foreign_intervals','foreign','다른 화자'],['uncertain_voice_intervals','unknown','불확실한 목소리'],['voice_intervals','','대상 인물 목소리']].map(([key,cls,label])=>(state.summaryJob?.[key]||[]).map(v=>rect(v[0],v[1],`timeline-interval ${cls}`,`${label} · ${timeString(v[0])} ~ ${timeString(v[1])}`)).join('')).join('')+range()+cursor();
    $('tlAudio').querySelectorAll('.timeline-audio-bound,.timeline-range').forEach(el=>el.remove());
    const audioSegments=state.segments.filter(s=>s.selected!==false&&!s.audio_muted).map(s=>rect(s.audio_start??s.start,s.audio_end??s.end,'timeline-audio-bound','저장할 음성 범위')).join('');
    $('tlAudio').insertAdjacentHTML('beforeend',audioSegments+range());
    $('tlAudio').querySelector('.timeline-cursor').style.left=percent(t.position)+'%';
    card.querySelectorAll('[data-left]').forEach(el=>{el.style.left=el.dataset.left+'%';if(el.dataset.width)el.style.width=el.dataset.width+'%';});
    for(const id of ['tlAudio','tlVoice']){const el=$(id);el.setAttribute('aria-valuemin',String(t.start));el.setAttribute('aria-valuemax',String(t.start+t.span));el.setAttribute('aria-valuenow',String(t.position));}
    $('tlPosition').textContent=timeString(t.position);$('tlScroll').max=String(Math.max(0,d-t.span));$('tlScroll').value=String(t.start);
    drawWave();controls();
  }
  function drawWave(){
    const canvas=$('tlWave'),width=Math.max(1,canvas.clientWidth),height=64,scale=window.devicePixelRatio||1;
    canvas.width=Math.round(width*scale);canvas.height=height*scale;const c=canvas.getContext('2d');c.scale(scale,scale);c.clearRect(0,0,width,height);
    c.strokeStyle='#d5e1e6';c.beginPath();c.moveTo(0,height/2);c.lineTo(width,height/2);c.stroke();
    if(!t.wave||Math.abs(t.wave.start-t.start)>.002||Math.abs(t.wave.duration-t.span)>.06){c.fillStyle='#8b9ba0';c.font='11px Segoe UI';c.fillText(t.span>120?'확대하면 실제 소리 크기를 읽습니다':t.waveLoading?'소리를 읽고 있습니다…':'소리 막대를 읽어 주세요',12,24);return;}
    const values=t.wave.values,n=values.length;c.fillStyle='#568da7';
    for(let i=0;i<n;i++){const x=i*width/n,h=values[i]*52;c.fillRect(x,(height-h)/2,Math.max(1,width/n*.8),Math.max(1,h));}
  }
  function waveIdentity(){return `${state.source}|${t.start.toFixed(5)}|${t.span.toFixed(5)}`;}
  function queueWave(){clearTimeout(waveTimer);waveTimer=setTimeout(()=>readWave().catch(e=>say(e.message,true)),650);}
  async function readWave(force=false){
    if(!ready()||busy()||t.span>120||duration()<=0)return;
    const key=waveIdentity();if(!force&&t.waveKey===key)return;
    if(t.waveCache.has(key)&&!force){t.wave=t.waveCache.get(key);t.waveKey=key;drawWave();return;}
    const rev=++t.revision,path=state.source,start=t.start,span=t.span;t.waveLoading=true;drawWave();controls();
    try{
      const result=await api('/api/waveform',{path,start,duration:span,bins:1200});
      if(rev!==t.revision||path!==state.source||key!==waveIdentity())return;
      t.wave=result;t.waveKey=key;t.waveCache.set(key,result);if(t.waveCache.size>8)t.waveCache.delete(t.waveCache.keys().next().value);
      say(result.has_audio?'소리 막대를 읽었습니다. 목소리 색 막대는 자동 탐색 결과입니다.':'이 파일에는 음성 트랙이 없습니다.');
    }catch(error){if(rev!==t.revision||path!==state.source||key!==waveIdentity())return;throw error;}
    finally{if(rev===t.revision){t.waveLoading=false;drawWave();controls();}}
  }
  async function framePreview(){
    if(!ready()||!$('tlAutoPreview').checked||!$('player').paused)return;
    const rev=++frameRevision,epoch=frameEpoch,path=state.source,pos=Math.max(0,Math.min(t.position,Math.max(0,duration()-1/fps())));
    const key=String(Math.round(pos*fps()));let blob=frameCache.get(key);const cached=Boolean(blob);
    if(blob){frameCache.delete(key);frameCache.set(key,blob);}
    else{
      // At most one extraction runs for this editor. Skip intermediate requests
      // while the user continues moving, and keep a bounded cache for revisits.
      $('previewLabel').textContent=`${timeString(pos)} 화면 불러오는 중…`;
      if(frameBusy){framePending=true;return;}
      frameBusy=true;
      try{
        blob=await api('/api/frame',{path,time:pos},{binary:true});
        if(epoch===frameEpoch){
          frameCache.set(key,blob);frameCacheBytes+=blob.size;
          while(frameCache.size>96||frameCacheBytes>12*1024*1024){const first=frameCache.keys().next().value;frameCacheBytes-=frameCache.get(first).size;frameCache.delete(first);}
        }
      }catch(error){if(epoch!==frameEpoch||path!==state.source||!ready())return;throw error;}
      finally{
        frameBusy=false;
        if(framePending){framePending=false;clearTimeout(frameTimer);frameTimer=setTimeout(()=>framePreview().catch(e=>say(e.message,true)),0);}
      }
    }
    // Show completed frames while a key is held. A newer displayed frame still
    // wins, and the single pending request always follows the latest position.
    if(rev<frameDisplayedRevision||epoch!==frameEpoch||path!==state.source||!ready()||!$('tlAutoPreview').checked||!$('player').paused)return;
    frameDisplayedRevision=rev;
    if(state.frameUrl)URL.revokeObjectURL(state.frameUrl);state.frameUrl=URL.createObjectURL(blob);
    $('frameImage').src=state.frameUrl;$('frameImage').classList.remove('hidden');$('monitorEmpty').classList.add('hidden');$('absoluteTime').textContent=timeString(pos);
    $('previewLabel').textContent=`${timeString(pos)} 화면${cached?' · 보관한 화면':''}${rev<frameRevision?' · 이동 중':''}`;
  }
  function followPreview(){
    if(!ready()||!$('tlAutoPreview').checked)return;
    const player=$('player'),relative=t.position-state.previewStart;
    if(state.previewPath===state.source&&player.readyState>=2&&Number.isFinite(player.duration)&&relative>=0&&relative<player.duration-1/fps()){
      frameDisplayedRevision=frameRevision;framePending=false;
      player.currentTime=relative;$('frameImage').classList.add('hidden');$('monitorEmpty').classList.add('hidden');
      $('absoluteTime').textContent=timeString(t.position);$('previewLabel').textContent=`${timeString(t.position)} 화면 · 준비된 영상에서 즉시 이동`;
      return;
    }
    void framePreview().catch(e=>say(e.message,true));
  }
  function move(position,{preview=true,follow=true,exact=false}={}){
    if(preview)t.reviewClip=null;
    if(!duration())return;t.position=exact?Math.max(0,Math.min(duration(),position)):snap(position);let shifted=false;
    const active=M.indexAt(state.segments,t.position);
    if(active!==t.active){t.active=active;syncFields();}
    if(follow&&(t.position<t.start||t.position>t.start+t.span)){t.start=Math.max(0,Math.min(t.position-t.span/3,duration()-t.span));shifted=true;t.revision++;t.waveLoading=false;queueWave();}
    if(preview){stopSegmentPlayback();$('seekTime').value=timeString(t.position);clearTimeout(frameTimer);frameRevision++;followPreview();}
    if(preview||shifted)render();else{
      for(const id of ['tlVideo','tlAudio','tlVoice'])$(id).querySelector('.timeline-cursor').style.left=percent(t.position)+'%';
      $('tlOverview').querySelector('.timeline-cursor').style.left=100*t.position/(duration()||1)+'%';
      $('tlPosition').textContent=timeString(t.position);for(const id of ['tlOverview','tlAudio','tlVoice'])$(id).setAttribute('aria-valuenow',String(t.position));
      showSelectedPoint();showReviewClip();
    }
  }
  function point(event,element,full=false){const box=element.getBoundingClientRect(),ratio=Math.max(0,Math.min(1,(event.clientX-box.left)/box.width));return snap(full?ratio*duration():t.start+ratio*t.span);}
  function choose(index){t.reviewClip=null;t.active=index;t.baselineActive=index;syncFields();render();}
  $('tlVideo').addEventListener('click',event=>{
    if(t.ignoreClick){t.ignoreClick=false;return;}const marker=event.target.closest('[data-tl-point]');
    if(marker){move(Number(marker.dataset.tlPoint),{exact:true});$('tlVideo').focus({preventScroll:true});return;}
    const el=event.target.closest('[data-tl-segment]');if(el)choose(Number(el.dataset.tlSegment));move(point(event,$('tlVideo')));$('tlVideo').focus({preventScroll:true});
  });
  for(const id of ['tlAudio','tlVoice','tlOverview']){
    $(id).onclick=event=>move(point(event,$(id),id==='tlOverview'));
    $(id).onkeydown=event=>{if(['Home','End'].includes(event.key)){event.preventDefault();move(event.key==='Home'?0:duration());}};
  }
  $('tlVideo').addEventListener('pointerdown',event=>{
    const handle=event.target.closest('[data-edge],[data-tl-point]');if(!handle||!editable())return;
    const time=handle.dataset.tlPoint!==undefined?Number(handle.dataset.tlPoint):state.segments[Number(handle.dataset.index)][handle.dataset.edge];
    if(!M.pointAt(state.segments,time,duration(),fps()))return;
    event.preventDefault();event.stopPropagation();
    t.drag={time,before:M.copy(state.segments),value:time,offset:time-point(event,$('tlVideo')),pointer:event.pointerId,moved:false};
    $('tlVideo').setPointerCapture(event.pointerId);
  });
  $('tlVideo').addEventListener('pointermove',event=>{
    const drag=t.drag;if(!drag)return;
    const points=M.editPoints(drag.before,duration()),index=points.findIndex(p=>p.time===drag.time),step=1/fps();
    const low=index>0?points[index-1].time+step:0,high=(points[index+1]?.time??duration())-step;
    if(low>high)return;
    const value=Math.max(low,Math.min(point(event,$('tlVideo'))+drag.offset,high));
    drag.value=value;drag.moved=true;
    state.segments=M.movePoint(drag.before,drag.time,value,duration(),fps()).rows;t.position=value;t.active=M.indexAt(state.segments,t.position);syncFields();render();
  });
  function finishDrag(cancel=false){
    const drag=t.drag;if(!drag)return;t.drag=null;t.ignoreClick=drag.moved;
    if(cancel){state.segments=drag.before;syncFields();render();return;}
    if(drag.moved){t.beforePosition=drag.time;changed();move(drag.value,{exact:true});say('편집 포인트를 옮겨 양쪽 포함·제외 경계를 조정했습니다.');}
    else{t.ignoreClick=true;move(drag.time,{exact:true});}
    $('tlVideo').focus({preventScroll:true});
  }
  $('tlVideo').addEventListener('pointerup',()=>finishDrag());$('tlVideo').addEventListener('pointercancel',()=>finishDrag(true));
  $('tlScroll').oninput=()=>{t.start=Number($('tlScroll').value);t.revision++;t.waveLoading=false;render();queueWave();};
  $('tlZoom').onchange=()=>{t.span=$('tlZoom').value==='full'?duration():Number($('tlZoom').value);t.start=Math.max(0,t.position-t.span/3);t.revision++;t.waveLoading=false;render();queueWave();};
  bind('tlFit',()=>{const s=state.segments[t.active];if(!s)return;t.span=Math.min(duration(),Math.max(5,s.end-s.start+4));t.start=Math.max(0,s.start-2);t.revision++;t.waveLoading=false;$('tlZoom').value='';render();queueWave();});
  bind('tlFirst',()=>move(0,{exact:true}));bind('tlLast',()=>move(duration(),{exact:true}));
  for(const [id,direction] of [['tlPrev',-1],['tlNext',1]])bind(id,()=>{const next=M.neighbor(state.segments,t.position,direction,fps(),duration());if(next!==undefined)move(next,{exact:true});});
  for(const [id,direction] of [['tlMoveBack',-1],['tlMoveForward',1]])bind(id,()=>{assertEdit();const point=M.pointAt(state.segments,t.position,duration(),fps());if(!point)throw Error('Prev·Next로 옮길 포인트에 먼저 이동하세요.');const result=M.movePoint(state.segments,point.time,point.time+direction/fps(),duration(),fps());t.beforePosition=t.position;state.segments=result.rows;t.position=result.time;t.active=M.indexAt(state.segments,t.position);changed();move(result.time,{exact:true});say('편집 포인트를 1프레임 옮겼습니다. 앞뒤 포함·제외 구간도 함께 조정했습니다.');});
  for(const [id,step] of [['tlBack60',-60],['tlBack10',-10],['tlBackHalf',-.5],['tlBack1',-1],['tlForward1',1],['tlForwardHalf',.5],['tlForward10',10],['tlForward60',60]])bind(id,()=>move(t.position+step));
  bind('tlBackFrame',()=>move(t.position-1/fps()));bind('tlForwardFrame',()=>move(t.position+1/fps()));
  const basePlayChunk=playSegmentChunk;
  playSegmentChunk=async function(sequence){
    if(!sequence.timeline)return basePlayChunk(sequence);
    const start=sequence.next,length=Math.min(60,sequence.end-start);sequence.next+=length;
    return showPreview(start,length,{sequence,autoplay:true,label:`타임라인 ${timeString(start)}부터 재생 · 필요한 부분만 순서대로 준비`});
  };
  bind('tlPlay',async()=>{requireSource();t.reviewClip=null;clearTimeout(frameTimer);frameRevision++;framePending=false;if(t.position>=duration())move(Math.max(0,duration()-1/fps()),{preview:false});await playSegmentChunk({timeline:true,path:state.source,start:t.position,end:duration(),next:t.position});});
  bind('tlPause',()=>{$('player').pause();stopSegmentPlayback();});
  for(const [id,edge] of [['tlPlaySelected',null],['tlReviewStart','start'],['tlReviewEnd','end']])bind(id,async()=>{
    requireSource();const index=reviewIndex(),clip=state.segments[index];
    if(!clip)throw Error('영상 막대에서 확인할 포함 구간을 먼저 선택하세요.');
    t.reviewClip=clip;t.reviewPreparing=true;controls();
    try{
      const at=edge?clip[edge]:clip.start;move(at,{preview:false,exact:true});
      if(edge)await showPreview(Math.max(0,at-2),6,{autoplay:true,label:`${index+1}번 ${edge==='start'?'시작':'끝'} 경계 확인 · 앞뒤 6초`});
      else await playWholeSegment(index,{scroll:false});
    }finally{t.reviewPreparing=false;controls();}
  });
  bind('tlSetIn',()=>{assertEdit();t.in=t.position;$('tlIn').value=timeString(t.in);render();});
  bind('tlSetOut',()=>{assertEdit();t.out=t.position;$('tlOut').value=timeString(t.out);render();});
  for(const [id,key] of [['tlIn','in'],['tlOut','out']])$(id).onchange=()=>{try{t[key]=parseTime($(id).value);if(t[key]>duration())throw Error('원본 길이 안에서 지정하세요.');render();}catch(e){say(e.message,true);syncFields();}};
  bind('tlNew',()=>{assertEdit();t.active=-1;t.in=t.position;t.out=Math.min(duration(),t.position+10);syncFields();render();say('시작·끝을 지정한 뒤 ‘시작·끝 범위 적용’을 누르면 새 구간이 추가됩니다.');});
  bind('tlApplyRange',()=>{assertEdit();const result=M.put(state.segments,t.active,parseTime($('tlIn').value),parseTime($('tlOut').value),duration());state.segments=result.rows;t.active=result.index;changed();say('입력한 시작·끝 범위를 편집 구간에 반영했습니다.');});
  function markHere(selected,cut=false){assertEdit();const old=state.segments[M.indexAt(state.segments,t.position)],wasIncluded=old&&old.selected!==false;const result=M.mark(state.segments,t.position,selected,duration(),fps());state.segments=result.rows;t.position=result.time;t.active=M.indexAt(state.segments,t.position);changed();move(result.time,{exact:true});say(cut&&wasIncluded?'분할 포인트를 추가했습니다. 앞뒤 구간은 모두 포함 상태를 유지합니다.':`현재 포인트부터 다음 포인트까지 ${selected?'포함':'제외'}합니다. 다음 포인트가 없으면 원본 끝까지 이어집니다.`);}
  bind('tlCut',()=>markHere(true,true));bind('tlInclude',()=>markHere(true));bind('tlExclude',()=>markHere(false));
  bind('tlSplit',()=>markHere(state.segments[M.indexAt(state.segments,t.position)]?.selected!==false&&M.indexAt(state.segments,t.position)>=0));
  bind('tlDelete',()=>{assertEdit();const result=M.deleteBackward(state.segments,t.position,duration(),fps());state.segments=result.rows;t.active=M.indexAt(state.segments,t.position);changed();say(`${timeString(result.deleted)} 포인트를 지웠습니다. 재생 위치는 그대로이며, Delete를 다시 누르면 바로 앞 포인트를 지웁니다.`);});
  let deleteHold,deleteRepeated=false;
  const stopDeleteHold=()=>{clearTimeout(deleteHold);};
  $('tlDelete').addEventListener('pointerdown',event=>{
    if(event.button!==0||$('tlDelete').disabled)return;
    deleteRepeated=false;stopDeleteHold();
    const repeat=()=>{if($('tlDelete').disabled)return;deleteRepeated=true;$('tlDelete').click();deleteHold=setTimeout(repeat,180);};
    deleteHold=setTimeout(repeat,450);
  });
  $('tlDelete').addEventListener('click',event=>{if(event.isTrusted&&deleteRepeated){event.stopImmediatePropagation();event.preventDefault();deleteRepeated=false;}},true);
  for(const type of ['pointerup','pointercancel','blur'])window.addEventListener(type,stopDeleteHold);
  $('tlDelete').addEventListener('pointerleave',stopDeleteHold);
  function requestClear(){assertEdit();if(state.segments.length)dialog.showModal();}
  window.requestTimelineClear=requestClear;bind('tlClear',requestClear);
  $('tlClearCancel').onclick=()=>dialog.close();
  bind('tlClearConfirm',()=>{assertEdit();state.segments=[];t.active=-1;changed();dialog.close();say('전체 구간을 비웠습니다. Undo로 되돌릴 수 있습니다.');});
  function replay(from,to){assertEdit();const saved=from.pop();if(!saved)return;to.push({rows:M.copy(state.segments),active:t.active,position:t.position});state.segments=M.copy(saved.rows);t.active=saved.active;if(Number.isFinite(saved.position))t.position=saved.position;editReplay=true;try{changed();}finally{editReplay=false;}move(t.position,{exact:true});say('편집 포인트와 구간 수정을 되돌리거나 다시 적용했습니다.');}
  bind('tlUndo',()=>replay(t.undo,t.redo));bind('tlRedo',()=>replay(t.redo,t.undo));
  bind('tlSetAudioIn',()=>{$('tlAudioIn').value=timeString(t.position);});bind('tlSetAudioOut',()=>{$('tlAudioOut').value=timeString(t.position);});
  bind('tlAudioApply',()=>{assertEdit();const s=state.segments[t.active],a=parseTime($('tlAudioIn').value),b=parseTime($('tlAudioOut').value);if(!s||a<s.start||b>s.end||a>=b)throw Error('음성 시작·끝은 선택한 영상 구간 안에 지정하세요.');s.audio_start=a;s.audio_end=b;s.audio_muted=false;changed();say('유지할 음성 범위를 반영했습니다. 정확히 자르기 저장 시 범위 밖은 무음 처리됩니다.');});
  bind('tlReadAudio',()=>readWave(true));
  function describeLearning(value){
    const timing=`시작 ${value.start_frames>=0?'+':''}${value.start_frames}프레임 / 끝 ${value.end_frames>=0?'+':''}${value.end_frames}프레임`;
    $('tlLearnSummary').textContent=`${value.files}개 영상 등록 · 경계 예시 ${value.samples}개 · ${value.ready?'보정 사용 가능 · '+timing:'자료 수집 중 · 2개 이상 영상과 5개 이상의 일관된 수정이 필요합니다.'}`;
  }
  for(const [id,command] of [['tlLearnSave','save'],['tlLearnStatus','status'],['tlLearnApply','apply']])bind(id,async()=>{
    assertEdit();if(!state.analysisId)throw Error('편집 결과가 보관된 뒤 다시 시도하세요.');
    if(command==='save'&&!$('reviewConfirmed').checked)throw Error('앞뒤 경계를 확인하고 파일 저장의 확인란을 체크한 뒤 등록하세요.');
    t.learning=true;controls();
    const learningId=state.analysisId,learningPath=state.source;
    try{
      await flushDrafts();
      const result=await api('/api/edit-learning',{id:state.analysisId,command,review_confirmed:$('reviewConfirmed').checked});
      if(learningId!==state.analysisId||learningPath!==state.source||!ready())return;
      describeLearning(result);
      if(command==='apply'){state.segments=result.segments;t.active=M.indexAt(state.segments,t.position);t.learning=false;changed();say('학습한 경계 보정을 적용했습니다. 앞뒤 목소리를 다시 확인하세요. Undo로 되돌릴 수 있습니다.');}
      else if(command==='save')say('현재 편집을 학습 자료로 등록했습니다. 같은 결과를 다시 등록하면 최신 수정으로 갱신합니다.');
    }finally{t.learning=false;controls();}
  });
  async function saveManual(){
    if(t.manualSaving||state.analysisId||!ready()||!state.segments.length)return;
    const path=state.source,session=state.sourceSession;t.manualSaving=true;controls();say('직접 지정한 구간을 보관하고 있습니다…');
    try{
      const result=await api('/api/manual-review',{path,person:state.person,segments:M.copy(state.segments)});
      if(path!==state.source||session!==state.sourceSession||state.analysisId)return;
      state.analysisId=result.id;rememberReview(result.id);syncIdentity();baseSaveDraft();say('직접 지정한 구간도 자동 보관됩니다.');
    }catch(e){say('구간 보관에 실패했습니다. 다시 수정하거나 Cut을 눌러 재시도하세요. '+e.message,true);toast('구간 보관 실패: '+e.message,true);}
    finally{t.manualSaving=false;controls();}
  }
  const baseSaveDraft=saveDraft;
  saveDraft=function(){
    syncIdentity();const rows=M.copy(state.segments);
    if(JSON.stringify(rows)!==JSON.stringify(t.baseline)){
      if(!editReplay){t.undo.push({rows:M.copy(t.baseline),active:t.baselineActive??Math.min(t.active,t.baseline.length-1),position:t.beforePosition??t.position});if(t.undo.length>40)t.undo.shift();t.redo=[];}
      t.baseline=rows;t.baselineActive=t.active;
    }
    t.beforePosition=undefined;
    baseSaveDraft();if(!state.analysisId)void saveManual();render();
  };
  const baseRenderSegments=renderSegments;renderSegments=function(){baseRenderSegments();syncFields();render();};
  const baseUpdateButtons=updateButtons;updateButtons=function(){baseUpdateButtons();render();};
  const baseSummary=renderAnalysisSummary;renderAnalysisSummary=function(job){baseSummary(job);render();};
  const originalFetch=window.fetch.bind(window);
  window.fetch=(url,options)=>{
    if(url==='/api/export'&&options?.body&&$('studioMuteMargins').checked&&$('exportMode').value==='accurate'){
      const payload=JSON.parse(options.body);payload.segments=payload.segments.map(s=>{
        const original=state.segments.find(v=>v.start===s.start&&v.end===s.end);
        if(!original)return s;const bounded=M.bounds(original,s.start,s.end);
        return {...s,...(Number.isFinite(bounded.audio_start)?{audio_start:bounded.audio_start,audio_end:bounded.audio_end}:{}),...(bounded.audio_muted?{audio_muted:true}:{})};
      });options={...options,body:JSON.stringify(payload)};
    }
    return originalFetch(url,options);
  };
  $('player').addEventListener('timeupdate',()=>{if(!ready()||$('player').paused)return;move(state.previewStart+$('player').currentTime,{preview:false});});
  for(const type of ['play','pause','ended'])$('player').addEventListener(type,controls);
  $('segments').addEventListener('click',event=>{const row=event.target.closest('tr');if(row){const index=Array.from($('segments').children).indexOf(row);if(index>=0)choose(index);}});
  $('previewSource').addEventListener('click',()=>{t.reviewClip=null;try{move(parseTime($('seekTime').value),{preview:false});}catch{}});
  document.addEventListener('keydown',event=>{
    if(event.target.closest('input,textarea,select,dialog,[contenteditable="true"]')||event.ctrlKey||event.metaKey||event.altKey||!stage.contains(document.activeElement)||!ready())return;
    if(['ArrowLeft','ArrowRight'].includes(event.key)){
      event.preventDefault();event.stopPropagation();move(t.position+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?1:1/fps()));
    }else if(['Home','End'].includes(event.key)){
      event.preventDefault();event.stopPropagation();move(event.key==='Home'?0:duration(),{exact:true});
    }
  },true);
  document.addEventListener('keydown',event=>{
    if(event.target.closest('input,textarea,select,dialog')||(!card.contains(document.activeElement)&&!tools.contains(document.activeElement))||!editable())return;
    if(event.key==='Delete'){event.preventDefault();$('tlDelete').click();}
    else if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();$(event.shiftKey?'tlRedo':'tlUndo').click();}
  });
  new ResizeObserver(()=>drawWave()).observe($('tlAudio'));
  render();
})();
