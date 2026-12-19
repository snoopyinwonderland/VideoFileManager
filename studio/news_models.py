"""Local news-specific models: small faces, opening templates and speaker turns."""
from pathlib import Path
import hashlib
import json
import re
import time

import engine as E
import durable_storage

HERE=Path(__file__).resolve().parent
DIARIZER=None


def face_score(model,image,reference):
    small=E.cv2.resize(image,(640,360))
    model.detector.setScoreThreshold(.8)
    score=max((float(model.face_vector(small,f)@reference) for f in model.faces(small)),default=-1)
    if score<.5:
        model.detector.setScoreThreshold(.65)
        score=max(score,max((float(model.face_vector(image,f)@reference) for f in model.faces(image)),default=-1))
    model.detector.setScoreThreshold(.8)
    return score


def program_key(path):
    match=re.match(r'(.+?)_\d{8}_(\d{4})',Path(path).stem)
    return '_'.join(match.groups()) if match else None


def signature(image):
    gray=E.cv2.resize(E.cv2.cvtColor(image,E.cv2.COLOR_BGR2GRAY),(32,32)).astype(E.np.float32)
    dct=E.cv2.dct(gray)[:8,:8].reshape(-1)[1:]
    bits=(dct>E.np.median(dct)).astype(int).tolist()
    hsv=E.cv2.cvtColor(image,E.cv2.COLOR_BGR2HSV)
    hist=E.cv2.calcHist([hsv],[0,1],None,[12,4],[0,180,0,256]).reshape(-1)
    hist/=max(float(E.np.linalg.norm(hist)),1e-8)
    return {'bits':bits,'hist':hist.tolist()}


def similarity(left,right):
    hamming=sum(a!=b for a,b in zip(left['bits'],right['bits']))/63
    color=float(E.np.array(left['hist'])@E.np.array(right['hist']))
    return (1-hamming)*.75+color*.25


def template_path(profile_id,program=None):
    suffix='_'+hashlib.sha256(program.encode()).hexdigest()[:12] if program else ''
    return E.DATA/'intro_templates'/f'{profile_id}{suffix}.json'


def learn_intro(path,profile_id):
    profile=next((p for p in E.profiles() if p['id']==profile_id),None)
    if not profile:raise ValueError('참고 얼굴을 등록한 인물을 선택하세요.')
    if not re.search(r'(?:^|[ _.-])0001\s*\.ts$',Path(path).name,re.I):raise ValueError('완성된 0001.ts 인트로 편집본을 선택하세요.')
    info=E.metadata(path)
    if not 3<=info['duration']<=90:raise ValueError('완성된 짧은 인트로 편집본(3~90초)을 선택하세요.')
    key=program_key(path)
    if not key:raise ValueError('방송사_날짜_시각 형식의 편집 파일을 선택하세요.')
    features=[];hits=0
    model=E.models();reference=E.np.array(profile['face'],E.np.float32)
    # A bounded number of reference frames is kept; original videos are never copied.
    times=E.np.linspace(.2,max(.2,info['duration']-.3),min(24,int(info['duration']*2))).tolist()
    for second in times:
        raw=E.command(['-ss',second,'-i',path,'-frames:v','1','-vf','bwdif=mode=send_frame,scale=1280:720','-pix_fmt','yuvj420p','-f','image2pipe','-vcodec','mjpeg','pipe:1'])
        if not raw:continue
        image=E.cv2.imdecode(E.np.frombuffer(raw,E.np.uint8),E.cv2.IMREAD_COLOR)
        if image is None:continue
        hits+=face_score(model,image,reference)>=.42
        features.append({'time':second,**signature(image)})
    if hits<2:raise ValueError('이 인트로에서 대상 얼굴을 충분히 확인하지 못했습니다. 다른 편집본을 사용하세요.')
    value={'profile':profile_id,'person':profile['name'],'program':key,'source':str(path),'duration':info['duration'],
           'frames':features,'face_confirmations':int(hits),'created':time.time()}
    durable_storage.write_json(template_path(profile_id,key),value,backup=True)
    return {k:v for k,v in value.items() if k!='frames'}


def opening_template(path,profile_id):
    try:
        key=program_key(path)
        target=template_path(profile_id,key)
        value=durable_storage.read_json(target if target.exists() else template_path(profile_id))
        return value if value['program']==program_key(path) else None
    except (OSError,ValueError):return None


def opening_match(image,template):
    if not template:return None
    sig=signature(image)
    matches=[(similarity(sig,frame),frame['time']) for frame in template['frames']]
    score,second=max(matches)
    return second if score>=.91 else None


def opening_interval(matches,face_hits,template,lower,upper):
    if not template or len(matches)<3:return []
    # Require a consistent sequence, followed by the selected person's real face.
    offsets=[actual-reference for actual,reference in matches]
    median=float(E.np.median(offsets))
    good=[(actual,reference) for actual,reference in matches if abs(actual-reference-median)<1.5]
    if len(good)<3 or max(x for x,y in good)-min(x for x,y in good)<2:return []
    a=max(lower,median);b=min(upper,median+template['duration'])
    if not any(x<b+5 and y>a for x,y in face_hits):return []
    return [[a,b]]


def diarizer():
    global DIARIZER
    if DIARIZER is None:
        model=HERE/'models'/'model.onnx'
        if not model.exists():raise ValueError('화자 구간 모델을 먼저 준비하세요.')
        config=E.sherpa_onnx.OfflineSpeakerDiarizationConfig(
            segmentation=E.sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
                pyannote=E.sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(model),window_shift_ratio=.1),num_threads=1),
            embedding=E.sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(E.MODELS/'speaker.onnx'),num_threads=1),
            clustering=E.sherpa_onnx.FastClusteringConfig(num_clusters=-1,threshold=.5),
            min_duration_on=.12,min_duration_off=.1)
        if not config.validate():raise ValueError('화자 구간 모델 설정을 확인하세요.')
        DIARIZER=E.sherpa_onnx.OfflineSpeakerDiarization(config)
    return DIARIZER


def refine_voice(path,face_hits,reference,threshold,lower,upper,job):
    windows=E.merge_intervals([[max(lower,a-2),min(upper,b+90)] for a,b in face_hits],0)
    target=[];foreign=[];uncertain=[]
    model=E.models();sd=diarizer()
    stat=Path(path).stat()
    identity={'path':str(Path(path).resolve()),'bytes':stat.st_size,'mtime':stat.st_mtime_ns,
              'reference':hashlib.sha256(reference.tobytes()).hexdigest(),'threshold':threshold,'range':[lower,upper]}
    cache_path=E.DATA/'jobs'/f"{job['id']}.news-turns.json"
    try:cache=durable_storage.read_json(cache_path)
    except (OSError,ValueError):cache={'source':identity,'blocks':{}}
    if cache['source']!=identity:raise ValueError('원본 또는 참고 음성이 달라져 화자 분석을 이어할 수 없습니다.')
    for window_start,window_end in windows:
        cursor=window_start
        while cursor<window_end:
            E.check_cancel(job)
            end=min(window_end,cursor+90)
            key=f'{cursor:.4f}-{end:.4f}'
            if key in cache['blocks']:
                block=cache['blocks'][key];target.extend(block['target']);foreign.extend(block['foreign']);uncertain.extend(block.get('uncertain',[]));cursor=end;continue
            samples=E.audio_samples(path,cursor,end-cursor)
            turns=sd.process(samples).sort_by_start_time()
            by_speaker={}
            for turn in turns:
                a=max(0,int(turn.start*16000));b=min(len(samples),int(turn.end*16000))
                if b-a<.7*16000:continue
                by_speaker.setdefault(turn.speaker,[]).append(samples[a:min(b,a+8*16000)])
            scores={}
            for speaker,pieces in by_speaker.items():
                evidence=E.np.concatenate(pieces)[:20*16000]
                vector=model.voice_vector(evidence)
                scores[speaker]=float(vector@reference) if vector is not None else -1
            block_target=[];block_foreign=[];block_uncertain=[]
            for turn in turns:
                score=scores.get(turn.speaker,-1)
                span=[max(lower,cursor+turn.start),min(upper,cursor+turn.end)]
                if span[1]<=span[0]:continue
                if score>=threshold:block_target.append(span)
                elif score>=0 and score<threshold-.08:block_foreign.append(span)
                else:block_uncertain.append(span)
            target.extend(block_target);foreign.extend(block_foreign);uncertain.extend(block_uncertain)
            cache['blocks'][key]={'target':block_target,'foreign':block_foreign,'uncertain':block_uncertain}
            durable_storage.write_json(cache_path,cache,backup=True)
            E.job_update(job,message=f'화자 전환 경계 확인 · {end-lower:.0f}초 위치')
            cursor=end
    return E.merge_intervals(target,.2),E.merge_intervals(foreign,0),E.merge_intervals(uncertain,0)
