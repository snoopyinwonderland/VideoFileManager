"""Resumable face and voice scanning; checkpoints contain actual detection evidence."""
import hashlib
import json
from pathlib import Path
import subprocess
import time

import durable_storage
import engine as E


def analyze(job,payload):
    path=payload['path']
    profile=next((p for p in E.profiles() if p['id']==payload['profile']),None)
    if not profile:raise ValueError('먼저 대상 인물의 참고 얼굴과 음성을 등록하세요.')
    info=E.metadata(path)
    start,end=E.analysis_range(payload,info['duration'])
    before,after=E.padding_frames(payload)
    face_threshold=float(payload.get('face_threshold',.42))
    voice_threshold=float(payload.get('voice_threshold',.80))
    sample_rate=2.0
    stat=Path(path).stat()
    identity={'path':str(Path(path).resolve()),'bytes':stat.st_size,'modified':stat.st_mtime_ns}
    reference=hashlib.sha256(json.dumps([profile['face'],profile['voice']]).encode()).hexdigest()
    target=E.checkpoint_path(job['id'])
    saved=durable_storage.read_json(target) if target.exists() or target.with_name(target.name+'.bak').exists() else {}
    if saved and (saved.get('source')!=identity or saved.get('reference')!=reference or saved.get('range')!=[start,end]):
        raise ValueError('원본 영상 또는 참고 인물 정보가 변경되어 이어할 수 없습니다. 파일을 확인하고 새로 탐색하세요.')
    face_hits=saved.get('face_hits',[])
    voice_hits=saved.get('voice_hits',[])
    foreign=saved.get('foreign',[])
    state={'next_frame':saved.get('next_frame',0),'face_done':saved.get('face_done',False),'audio_cursor':saved.get('audio_cursor',start)}
    last_save=0

    def checkpoint(force=False):
        nonlocal last_save
        if not force and time.monotonic()-last_save<5:return
        now=time.time()
        stage='voice' if state['face_done'] else 'face'
        position=state['audio_cursor'] if state['face_done'] else min(end,start+state['next_frame']/sample_rate)
        durable_storage.write_json(target,{'schema':1,'source':identity,'reference':reference,'range':[start,end],
            **state,'face_hits':E.merge_intervals(face_hits,0),'voice_hits':E.merge_intervals(voice_hits,0),
            'foreign':E.merge_intervals(foreign,0),'saved_at':now},backup=True)
        E.job_update(job,saved_at=now,saved_position=position,checkpoint_stage=stage)
        last_save=time.monotonic()

    job['_checkpoint']=checkpoint
    E.job_update(job,info=info,range=[start,end],person=profile['name'])
    checkpoint(force=True)
    try:
        with E.AI_LOCK:
            model=E.models()
            face_ref=E.np.array(profile['face'],E.np.float32)
            voice_ref=E.np.array(profile['voice'],E.np.float32)
            if not state['face_done']:
                position=start+state['next_frame']/sample_rate
                if position<end:
                    args=E.ffmpeg_arguments(['-ss',position,'-i',path,'-t',end-position,'-an',
                        '-vf',E.FRAME_FILTER+f',fps={sample_rate}','-pix_fmt','bgr24','-f','rawvideo','pipe:1'])
                    err_path=E.DATA/'jobs'/f"{job['id']}.ffmpeg.log"
                    with err_path.open('ab') as err:
                        process=E.resource_policy.popen(args,stdout=subprocess.PIPE,stderr=err)
                        try:
                            while True:
                                E.check_cancel(job)
                                raw=process.stdout.read(640*360*3)
                                if len(raw)!=640*360*3:break
                                image=E.np.frombuffer(raw,E.np.uint8).reshape(360,640,3)
                                t=start+state['next_frame']/sample_rate
                                score=max((float(model.face_vector(image,f)@face_ref) for f in model.faces(image)),default=-1)
                                if score>=face_threshold:face_hits.append([max(start,t-.25),min(end,t+.25)])
                                state['next_frame']+=1
                                if state['next_frame']%10==0:
                                    E.job_update(job,progress=min(49,50*(t-start)/(end-start)),message=f'얼굴 탐색 · {t-start:.0f} / {end-start:.0f}초')
                            if process.wait(timeout=15):
                                raise ValueError('화면 분석 중 원본을 읽지 못했습니다. '+err_path.read_text(encoding='utf-8',errors='replace')[-600:])
                            if state['next_frame']/sample_rate<(end-start)*.90:
                                raise ValueError('화면 분석이 예상 길이보다 일찍 끝났습니다. 손상 구간을 나눠 분석하세요.')
                        finally:
                            if process.poll() is None:process.kill();process.wait()
                            process.stdout.close();E.resource_policy.release(process)
                state['face_done']=True
                checkpoint(force=True)

            cursor=state['audio_cursor']
            while cursor<end:
                E.check_cancel(job)
                block_start=max(start,cursor-1)
                block_end=min(end,cursor+31)
                samples=E.audio_samples(path,block_start,block_end-block_start)
                speech=model.speech_intervals(samples)
                block_voice=[];block_foreign=[]
                t=cursor
                while t<min(end,cursor+30):
                    E.check_cancel(job)
                    local=t-block_start
                    spans=[(a,b) for a,b in speech if a<local+.5 and b>local]
                    if spans:
                        a=max(0,int((local-.55)*16000));b=min(len(samples),int((local+1.05)*16000))
                        vec=model.voice_vector(samples[a:b])
                        score=float(vec@voice_ref) if vec is not None else -1
                        dest=block_voice if score>=voice_threshold else block_foreign
                        dest.extend([max(t,block_start+sa),min(t+.5,block_start+sb,end)] for sa,sb in spans)
                    t+=.5
                voice_hits.extend(block_voice);foreign.extend(block_foreign)
                cursor=min(end,cursor+30);state['audio_cursor']=cursor
                E.job_update(job,progress=50+49*(cursor-start)/(end-start),message=f'목소리 탐색 · {cursor-start:.0f} / {end-start:.0f}초')
                checkpoint(force=True)

            face_hits=E.merge_intervals(face_hits,.3)
            voice_hits=E.merge_intervals(voice_hits,.25)
            foreign=E.merge_intervals(foreign,0)
            candidates=E.candidate_intervals(face_hits,voice_hits,payload.get('analysis_mode','presenter'))
            combined=E.padded_intervals(candidates,foreign,before/info['fps'],after/info['fps'],start,end)
            segments=[]
            for a,b in combined:
                if b-a<.35:continue
                reasons=[]
                if any(x<b and y>a for x,y in face_hits):reasons.append('얼굴')
                if any(x<b and y>a for x,y in voice_hits):reasons.append('목소리')
                edges=any((x<a+.8 and y>a) or (x<b and y>b-.8) for x,y in foreign)
                segments.append({'start':round(a,4),'end':round(b,4),'reason':' + '.join(reasons),'review':True,'edge_warning':edges})
            E.job_update(job,segments=segments,face_intervals=face_hits,voice_intervals=voice_hits,
                message=f'{len(segments)}개 후보 구간을 찾았습니다. 앞뒤 목소리를 확인한 뒤 저장하세요.')
    finally:job.pop('_checkpoint',None)
