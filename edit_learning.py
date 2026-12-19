"""Learn small boundary corrections from explicitly confirmed local edits.

This is an inspectable robust estimator, not neural-network fine tuning.
Split/merged clips and large content changes are retained as examples but
excluded from the timing estimator because correspondence is ambiguous.
"""
from pathlib import Path
import math
import re
import statistics
import time

import durable_storage
import engine as E


def context(job):
    payload=job['payload']
    match=re.match(r'(.+?)_\d{8}_(\d{4})',Path(payload['path']).stem)
    return {'person':job.get('person') or payload.get('person'),
            'program':'_'.join(match.groups()) if match else Path(payload['path']).stem,
            'model':'studio-news-v1' if job.get('studio_news') or payload.get('studio_news') else 'cutter-v1',
            'mode':payload.get('analysis_mode','presenter')}


def selected(rows):
    return [dict(s) for s in rows if s.get('selected',True)]


def matched_offsets(suggested,confirmed,fps):
    def compatible(a,b):
        overlap=max(0,min(a['end'],b['end'])-max(a['start'],b['start']))
        return overlap>=.5*max(a['end']-a['start'],b['end']-b['start'])
    result=[]
    for old in suggested:
        matches=[s for s in confirmed if compatible(old,s)]
        if len(matches)!=1:continue
        new=matches[0]
        if sum(compatible(s,new) for s in suggested)!=1:continue
        start=(new['start']-old['start'])*fps;end=(new['end']-old['end'])*fps
        if max(abs(start),abs(end))>2*fps:continue
        result.append({'start_frames':round(start,3),'end_frames':round(end,3)})
    return result


def summary(job):
    key=context(job);latest={}
    folder=E.DATA/'training'/'edits'
    if folder.exists():
        for path in folder.glob('*.json'):
            try:
                item=durable_storage.read_json(path)
                if item.get('context')!=key:continue
                identity=item['source_identity'];source=(item['source'],identity['bytes'],identity['modified'])
                if item.get('updated',0)>latest.get(source,{}).get('updated',-1):latest[source]=item
            except (OSError,ValueError,KeyError,TypeError):continue
    offsets=[x for row in latest.values() for x in row['offsets']]
    usable_files=sum(bool(row['offsets']) for row in latest.values())
    start=statistics.median(x['start_frames'] for x in offsets) if offsets else 0
    end=statistics.median(x['end_frames'] for x in offsets) if offsets else 0
    spread=max((statistics.median(abs(x[k]-v) for x in offsets) for k,v in [('start_frames',start),('end_frames',end)]),default=0) if offsets else 0
    ready=usable_files>=2 and len(offsets)>=5 and spread<=3
    return {'files':len(latest),'usable_files':usable_files,'samples':len(offsets),'ready':ready,
            'start_frames':round(start),'end_frames':round(end),'spread_frames':round(spread,2),
            'context':key,'method':'median-boundary-offset'}


def projection(rows):
    return [(round(float(s['start']),4),round(float(s['end']),4),s.get('selected',True)) for s in rows]


def proposal(job,learned):
    if not learned['ready']:raise ValueError('같은 인물·방송의 2개 이상 영상에서 일관된 경계 수정 예시 5개가 필요합니다.')
    if job['payload'].get('manual'):raise ValueError('학습 보정은 새 자동 탐색 후보에 적용하세요. 직접 만든 구간은 학습 자료로 등록할 수 있습니다.')
    original=job['segments'];draft=job.get('draft',{}).get('segments',original)
    if projection(draft)!=projection(original):raise ValueError('수동 수정 전의 자동 탐색 후보에만 적용할 수 있습니다. 현재 수정값은 유지했습니다.')
    duration=float(job['info']['duration']);fps=float(job['info']['fps']);out=[]
    for i,row in enumerate(original):
        old_a,old_b=float(row['start']),float(row['end'])
        a=max(0,old_a+learned['start_frames']/fps)
        b=min(duration,old_b+learned['end_frames']/fps)
        # Do not expand through a different speaker or a neighboring clip.
        for x,y in job.get('foreign_intervals',[]):
            if y<=old_a and y>a:a=y
            if x>=old_b and x<b:b=x
        if i:a=max(a,float(original[i-1]['end']))
        if i+1<len(original):b=min(b,float(original[i+1]['start']))
        if b-a<1/fps:raise ValueError('학습 보정 후 경계가 겹칩니다. 현재 구간은 유지했습니다.')
        result={**row,'start':round(a,4),'end':round(b,4),'review':True}
        if 'audio_start' in row and 'audio_end' in row:
            aa=max(a,row['audio_start']);ab=min(b,row['audio_end'])
            result.update(audio_start=aa if aa<ab else a,audio_end=ab if aa<ab else b,
                          audio_muted=bool(row.get('audio_muted')) or aa>=ab)
        out.append(result)
    return out


def handle(body):
    ident=str(body.get('id',''));job=E.get_job(ident)
    if job['kind']!='analysis' or job['status']!='complete':raise ValueError('완료된 편집 결과를 먼저 여세요.')
    command=body.get('command','status')
    if command=='save':
        if body.get('review_confirmed') is not True:raise ValueError('앞뒤 경계를 확인한 뒤 학습 자료로 등록하세요.')
        path=Path(job['payload']['path']);stat=path.stat()
        draft=job.get('draft',{}).get('segments',job['segments']);confirmed=selected(draft)
        if not confirmed:raise ValueError('포함할 구간을 하나 이상 지정하세요.')
        fps=float(job['info']['fps'])
        if not math.isfinite(fps) or fps<=0:raise ValueError('영상의 프레임 정보를 확인하세요.')
        offsets=[] if job['payload'].get('manual') else matched_offsets(selected(job['segments']),confirmed,fps)
        value={'schema':1,'analysis_id':ident,'source':str(path.resolve()),
               'source_identity':{'bytes':stat.st_size,'modified':stat.st_mtime_ns},
               'context':context(job),'fps':fps,'suggested':job['segments'],'confirmed':confirmed,
               'edit_regions':draft,'offsets':offsets,'updated':time.time(),
               'method':'median-boundary-offset','neural_network_retrained':False}
        with E.LOCK:durable_storage.write_json(E.DATA/'training'/'edits'/f'{ident}.json',value,backup=True)
    elif command not in ('status','apply'):raise ValueError('지원하지 않는 학습 요청입니다.')
    learned=summary(job)
    if command=='apply':return {**learned,'segments':proposal(job,learned)}
    return learned


def recover_exports(roots,person,destination=None):
    """Recover approved boundaries even after queue removal or source removal.

    Completed export requests are immutable review snapshots. Later partial
    exports replace only overlapping examples; they do not erase the rest of
    a previously exported programme. Cancelled attempts are never labels.
    """
    analyses={};exports={};roots=[Path(root).resolve() for root in roots]
    def source_key(path):return str(Path(path).resolve()).casefold()
    def valid(rows,duration):
        return isinstance(rows,list) and 0<len(rows)<=1000 and all(
            isinstance(s,dict) and isinstance(s.get('start'),(int,float)) and isinstance(s.get('end'),(int,float))
            and math.isfinite(s['start']+s['end']) and 0<=s['start']<s['end']<=duration+.001 for s in rows)
    for root in roots:
        for path in (root/'jobs').glob('*.json'):
            if not re.fullmatch(r'[a-f0-9]{32}\.json',path.name):continue
            try:
                job=durable_storage.read_json(path);payload=job.get('payload',{})
                if job.get('status')!='complete' or (job.get('person') or payload.get('person'))!=person:continue
                if job.get('kind')=='analysis' and not payload.get('manual') and valid(job.get('segments'),float(job['info']['duration'])):
                    analyses.setdefault(job['id'],[]).append((job,root))
                elif job.get('kind')=='export' and payload.get('review_confirmed') is True:
                    exports[job['id']]=(job,root)
            except (OSError,ValueError,KeyError,TypeError):continue
    groups={};unmatched=[]
    for export,root in exports.values():
        payload=export['payload'];key=source_key(payload['path']);linked=payload.get('analysis_id')
        candidates=[]
        for ident,copies in analyses.items():
            if linked and ident!=linked:continue
            for job,job_root in copies:
                if source_key(job['payload']['path'])==key and job.get('completed',0)<=export.get('created',0):
                    candidates.append((job,job_root));break
        candidates.sort(key=lambda row:row[0].get('completed',0),reverse=True)
        if not candidates or (not linked and len(candidates)>1 and candidates[0][0].get('completed')==candidates[1][0].get('completed')):
            unmatched.append(export['id']);continue
        job,job_root=candidates[0]
        if not valid(payload.get('segments'),float(job['info']['duration'])):
            unmatched.append(export['id']);continue
        group=groups.setdefault(job['id'],{'job':job,'root':job_root,'exports':[]})
        group['exports'].append(export)
    reports=[];destination=Path(destination or E.DATA)
    for ident,group in groups.items():
        job=group['job'];history=sorted(group['exports'],key=lambda j:(j.get('completed',j['created']),j['id']))
        examples=[]
        for export in history:
            incoming=selected(export['payload']['segments'])
            examples=[old for old in examples if not any(
                min(old['end'],new['end'])-max(old['start'],new['start'])>.0005 for new in incoming)]
            examples.extend({**s,'selected':True,'confirmed_export_id':export['id']} for s in incoming)
        examples.sort(key=lambda s:(s['start'],s['end']))
        path=Path(job['payload']['path']);identity=None
        for _,root in analyses[ident]:
            try:
                saved=durable_storage.read_json(root/'jobs'/f'{ident}.checkpoint.json').get('source',{})
                if saved.get('bytes')==job['info']['bytes'] and saved.get('modified') is not None:
                    identity={'bytes':saved['bytes'],'modified':saved['modified']};break
            except (OSError,ValueError,KeyError,TypeError):continue
        if identity is None:identity={'bytes':job['info']['bytes'],'modified':None}
        fps=float(job['info']['fps']);offsets=matched_offsets(selected(job['segments']),examples,fps)
        stamp=max(export.get('completed',export['created']) for export in history)
        target=destination/'training'/'edits'/f'{ident}.json';kept=False
        if target.exists():
            existing=durable_storage.read_json(target)
            kept=existing.get('origin')!='completed-export-recovery' and existing.get('updated',0)>=stamp
        if not kept:
            value={'schema':1,'analysis_id':ident,'source':str(path.resolve()),'source_identity':identity,
                   'context':context(job),'fps':fps,'suggested':job['segments'],'confirmed':examples,
                   'edit_regions':examples,'offsets':offsets,'updated':stamp,'recovered_at':time.time(),
                   'origin':'completed-export-recovery','source_available_at_import':path.exists(),
                   'exports':[{'id':e['id'],'completed':e.get('completed'),'confirmed':e['payload']['segments']} for e in history],
                   'method':'median-boundary-offset','neural_network_retrained':False}
            with E.LOCK:durable_storage.write_json(target,value,backup=True)
        reports.append({'analysis_id':ident,'source':str(path),'program':context(job)['program'],'model':context(job)['model'],
                        'confirmed':len(examples),'small_boundary_pairs':len(offsets),'export_snapshots':len(history),
                        'source_available':path.exists(),'preserved_newer_registration':kept,'record':str(target)})
    return {'records':reports,'unmatched_exports':unmatched,'completed_exports':len(exports)}
