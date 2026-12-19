(function(root){
  'use strict';
  const copy=rows=>rows.map(s=>({...s}));
  function bounds(segment,start,end){
    const s={...segment,start,end,review:true};
    if(Number.isFinite(segment.audio_start)&&Number.isFinite(segment.audio_end)){
      s.audio_start=Math.max(start,segment.audio_start);s.audio_end=Math.min(end,segment.audio_end);
      if(s.audio_start>=s.audio_end){s.audio_start=start;s.audio_end=end;s.audio_muted=true;}
    }
    return s;
  }
  function split(rows,index,time,fps=30){
    const s=rows[index],epsilon=1/fps*.5;
    if(!s||time<=s.start+epsilon||time>=s.end-epsilon)throw Error('나눌 위치를 선택한 영상 구간 안에 놓으세요.');
    const out=copy(rows);out.splice(index,1,bounds(s,s.start,time),bounds(s,time,s.end));return out;
  }
  function remove(rows,index){if(!rows[index])throw Error('먼저 영상 막대에서 구간 하나를 선택하세요.');return rows.filter((_,i)=>i!==index).map(s=>({...s}));}
  function exclude(rows,index){const out=copy(rows);if(!out[index])throw Error('먼저 영상 막대에서 구간 하나를 선택하세요.');out[index].selected=out[index].selected===false;return out;}
  function put(rows,index,start,end,duration){
    if(!Number.isFinite(start+end)||start<0||start>=end||end>duration+.0005)throw Error('시작·끝 위치를 원본 범위 안에 지정하세요.');
    const out=copy(rows),s=index>=0&&out[index];
    if(s){out[index]=bounds(s,start,Math.min(end,duration));return {rows:out,index};}
    if(out.length>=1000)throw Error('구간은 최대 1,000개까지 추가할 수 있습니다.');
    const added={start,end:Math.min(end,duration),selected:true,reason:'직접 지정',review:true};
    out.push(added);out.sort((a,b)=>a.start-b.start||a.end-b.end);return {rows:out,index:out.indexOf(added)};
  }
  function editPoints(rows,duration=Infinity){
    const events=new Map(),active=new Set();
    function event(time){if(!events.has(time))events.set(time,{starts:[],ends:[]});return events.get(time);}
    for(const s of rows){event(s.start).starts.push(s);event(s.end).ends.push(s);}
    return [...events.keys()].filter(p=>p>=0&&p<duration).sort((a,b)=>a-b).map(time=>{
      const item=events.get(time);for(const s of item.ends)active.delete(s);for(const s of item.starts)active.add(s);
      let current;for(const s of active)if(!current||s.start>current.start)current=s;
      return {time,selected:current?current.selected!==false:false};
    });
  }
  function pointAt(rows,time,duration,fps=30){
    const epsilon=.51/fps;
    return editPoints(rows,duration).filter(p=>Math.abs(p.time-time)<=epsilon).sort((a,b)=>Math.abs(a.time-time)-Math.abs(b.time-time))[0];
  }
  function indexAt(rows,time){
    let index=-1;
    rows.forEach((s,i)=>{if(s.start<=time&&time<s.end&&(index<0||s.start>=rows[index].start))index=i;});
    return index;
  }
  function pointRows(points,duration,previous){
    points=points.map(p=>({...p})).sort((a,b)=>a.time-b.time);
    if(points.length>1000)throw Error('편집 포인트는 최대 1,000개까지 지정할 수 있습니다.');
    return points.map((p,i)=>{
      const end=points[i+1]?.time??duration,index=indexAt(previous,p.time),old=previous[index];
      let row=old?bounds(old,p.time,end):{start:p.time,end,reason:'직접 지정',review:true};
      row.selected=p.selected;
      // Explicitly extending an included region must also include its new sound.
      if(p.selected&&old?.selected!==false&&Number.isFinite(old?.audio_start)&&Number.isFinite(old?.audio_end)){
        if(old.audio_muted&&(p.time<old.start||end>old.end)){
          row.audio_start=p.time<old.start?p.time:old.end;row.audio_end=end>old.end?end:old.start;row.audio_muted=false;
        }else if(!old.audio_muted){
          if(p.time<old.start)row.audio_start=p.time;
          if(end>old.end)row.audio_end=end;
        }
      }else if(p.selected&&(!old||old.selected===false)){
        delete row.audio_start;delete row.audio_end;delete row.audio_muted;
      }
      if(!p.selected)row.reason='저장 제외';
      else if(row.reason==='저장 제외')row.reason='직접 지정';
      return row;
    });
  }
  function mark(rows,time,selected,duration,fps=30){
    if(!Number.isFinite(time)||time<0||time>=duration)throw Error('원본 끝보다 앞에 편집 포인트를 지정하세요.');
    const points=editPoints(rows,duration),existing=pointAt(rows,time,duration,fps);
    if(existing)points.find(p=>p.time===existing.time).selected=Boolean(selected);
    else points.push({time,selected:Boolean(selected)});
    return {rows:pointRows(points,duration,rows),time:existing?.time??time};
  }
  function deletePoint(rows,time,duration,fps=30){
    const current=pointAt(rows,time,duration,fps);
    if(!current)throw Error('Prev·Next로 지울 포인트에 먼저 이동하세요.');
    return pointRows(editPoints(rows,duration).filter(p=>p.time!==current.time),duration,rows);
  }
  function deleteTarget(rows,time,duration,fps=30){
    return pointAt(rows,time,duration,fps)?.time??neighbor(rows,time,-1,fps,duration);
  }
  function deleteBackward(rows,time,duration,fps=30){
    const target=deleteTarget(rows,time,duration,fps);
    if(target===undefined)throw Error('현재 위치와 그 앞에 지울 포인트가 없습니다.');
    return {rows:deletePoint(rows,target,duration,fps),time,deleted:target};
  }
  function movePoint(rows,time,to,duration,fps=30){
    const points=editPoints(rows,duration),current=pointAt(rows,time,duration,fps),step=1/fps;
    if(!current)throw Error('Prev·Next로 옮길 포인트에 먼저 이동하세요.');
    const index=points.findIndex(p=>p.time===current.time),before=points[index-1]?.time,after=points[index+1]?.time??duration;
    if(!Number.isFinite(to)||to<0||to>=duration||(before!==undefined&&to-before<step-1e-8)||after-to<step-1e-8)throw Error('다른 포인트나 원본의 처음·끝을 넘어 옮길 수 없습니다.');
    points[index].time=to;
    const out=pointRows(points,duration,rows);
    // A moved boundary keeps the metadata of the regions on its two sides.
    const oldRegions=pointRows(editPoints(rows,duration),duration,rows);
    for(const i of [index-1,index]){
      if(i<0||!oldRegions[i])continue;
      const old=oldRegions[i];out[i]={...bounds(old,out[i].start,out[i].end),selected:out[i].selected};
    }
    return {rows:out,time:to};
  }
  function neighbor(rows,time,direction,fps=30,duration=Infinity){
    const points=editPoints(rows,duration).map(p=>p.time),epsilon=.51/fps;
    return direction<0?points.filter(p=>p<time-epsilon).at(-1):points.find(p=>p>time+epsilon);
  }
  const model={copy,bounds,split,remove,exclude,put,neighbor,editPoints,pointAt,indexAt,mark,deletePoint,deleteTarget,deleteBackward,movePoint};
  if(typeof module==='object'&&module.exports)module.exports=model;else root.TimelineModel=model;
})(globalThis);
