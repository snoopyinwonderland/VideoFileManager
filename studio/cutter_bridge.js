window.desktopFiles?.onFiles(async paths=>{
  if(busy()||state.restoringReview){toast('진행 중인 작업이 끝난 뒤 다시 전달해 주세요.',true);return;}
  if(paths.length===1){$('sourcePath').value=paths[0];try{await loadSource();return true;}catch(e){toast(e.message,true);}}
  else if(paths.length){$('queuePaths').value=paths.join('\n');$('queuePaths').closest('details').open=true;toast('대기열 경로에 넣었습니다. 대상 인물을 확인한 뒤 대기열에 추가하세요.');return true;}
});
const introSection=document.createElement('div');
introSection.innerHTML='<button id="learnIntro" class="quiet full">현재 영상으로 인트로 참고 등록</button><p class="hint">선택한 인물의 완성된 0001 편집본을 불러와 등록하세요. 같은 뉴스 시간대의 타이틀·음악·작은 진행 화면을 함께 찾습니다.</p>';
$('openReference').after(introSection);
document.getElementById('learnIntro').onclick=async()=>{
  const button=document.getElementById('learnIntro');button.disabled=true;
  try{requireSource();if(busy())throw new Error('진행 중인 작업이 끝난 뒤 등록하세요.');const p=profile();if(!p)throw new Error('인물의 참고 얼굴을 먼저 등록하세요.');
    toast('인트로 패턴을 확인하고 있습니다…');const result=await api('/api/studio/intro',{path:state.source,profile:p.id});toast(`${result.person} 인트로 패턴을 등록했습니다. 원본 영상을 선택해 탐색하세요.`);
  }catch(e){toast(e.message,true);}finally{button.disabled=false;}
};
if(!document.getElementById('studioMuteMargins')){
  const muteLabel=document.createElement('label');muteLabel.className='check-row';
  muteLabel.innerHTML='<input id="studioMuteMargins" type="checkbox" checked><span>여유 화면에 겹치는 다른 목소리 음소거 · 정확히 자르기</span>';
  $('reviewConfirmed').closest('label').before(muteLabel);
}
const originalFetch=window.fetch.bind(window);
window.fetch=(url,options)=>{
  if(url==='/api/export'&&options?.body&&document.getElementById('studioMuteMargins').checked&&$('exportMode').value==='accurate'){
    const payload=JSON.parse(options.body);
    payload.segments=payload.segments.map(segment=>{
      const source=state.segments.find(s=>s.start===segment.start&&s.end===segment.end);
      if(source?.audio_muted)return {...segment,audio_muted:true};
      if(source&&Number.isFinite(source.audio_start)&&Number.isFinite(source.audio_end)){
        const a=Math.max(segment.start,source.audio_start),b=Math.min(segment.end,source.audio_end);
        if(a<b)return {...segment,audio_start:a,audio_end:b};
      }
      return segment;
    });
    options={...options,body:JSON.stringify(payload)};
  }
  if(url==='/api/export'&&options?.body&&state.analysisId){const payload=JSON.parse(options.body);payload.analysis_id=state.analysisId;options={...options,body:JSON.stringify(payload)};}
  return originalFetch(url,options);
};
const baseRenderSegments=renderSegments;
renderSegments=function(){
  baseRenderSegments();
  document.querySelectorAll('#segments tr').forEach((row,index)=>{
    const segment=state.segments[index];
    if(!Number.isFinite(segment?.audio_start)||!Number.isFinite(segment?.audio_end))return;
    const details=document.createElement('details');details.className='studio-audio';
    const summary=document.createElement('summary');summary.textContent='음성 범위';details.append(summary);
    for(const [key,label] of [['audio_start','음성 시작'],['audio_end','음성 끝']]){
      const field=document.createElement('label');field.textContent=label;
      const input=document.createElement('input');input.value=timeString(segment[key]);input.setAttribute('aria-label',`${index+1}번 ${label}`);
      input.disabled=Boolean(state.pendingReview)||queueProcessing()||busy();
      input.onchange=()=>{
        try{
          const value=parseTime(input.value),a=key==='audio_start'?value:segment.audio_start,b=key==='audio_end'?value:segment.audio_end;
          if(a<segment.start||b>segment.end||a>=b)throw new Error('음성 범위는 영상 구간 안에 지정하세요.');
          segment[key]=value;segment.audio_muted=false;$('reviewConfirmed').checked=false;saveDraft();updateButtons();
        }catch(e){toast(e.message,true);input.value=timeString(segment[key]);}
      };
      field.append(input);details.append(field);
    }
    row.children[4].append(details);
  });
};
