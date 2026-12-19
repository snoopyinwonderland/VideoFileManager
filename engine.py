"""Local media processing. Bounded-memory decoding, explicit reference enrollment."""
from __future__ import annotations
import base64
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import threading
import time
import uuid
import traceback
import durable_storage

import resource_policy
resource_policy.configure_environment()

import cv2
import imageio_ffmpeg
import numpy as np
import sherpa_onnx

BASE = Path(__file__).resolve().parent
DATA = Path(os.environ.get('TV_CUTTER_DATA',str(BASE/'data'))).resolve()
MODELS = BASE / 'models'
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
HIDDEN = subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0
FRAME_FILTER = 'bwdif=mode=send_frame,scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,setsar=1'
for folder in ('cache', 'profiles', 'jobs'):
    (DATA / folder).mkdir(parents=True, exist_ok=True)
LOCK = threading.RLock()
AI_LOCK = threading.Lock()

def save_json(path, value):
    durable_storage.write_json(path,value,backup=True)

def ffmpeg_arguments(args,output=True,loglevel='error'):
    args=list(map(str,args))
    import joined_source
    expanded=[]
    for index,arg in enumerate(args):
        if index and args[index-1]=='-i' and joined_source.is_joined(arg):
            value=joined_source.load(arg)
            expanded.pop();expanded.extend(['-f','concat','-safe','0','-i',str(joined_source.playlist(arg,value))])
        else:expanded.append(arg)
    args=expanded
    threads=str(resource_policy.ffmpeg_threads())
    if output:
        args=[*args[:-1],'-threads',threads,args[-1]]
    return [FFMPEG,'-hide_banner','-loglevel',loglevel,'-nostdin',
            '-threads',threads,'-filter_threads',threads,'-filter_complex_threads',threads,*args]

def command(args, timeout=120):
    result = resource_policy.run(ffmpeg_arguments(args),timeout=timeout)
    if result.returncode:
        raise ValueError(result.stderr.decode('utf-8', 'replace')[-1800:] or '영상 처리 실패')
    return result.stdout

def metadata(path,allow_unavailable=False):
    import joined_source
    if joined_source.is_joined(path):return joined_source.load(path,allow_unavailable=allow_unavailable)['info']
    result = resource_policy.run(ffmpeg_arguments(['-i',path],output=False,loglevel='info'),timeout=40)
    text = result.stderr.decode('utf-8', 'replace')
    duration = re.search(r'Duration: (\d+):(\d+):(\d+\.\d+)', text)
    video = re.search(r'Video:.*', text)
    if not duration or not video:
        raise ValueError('영상 정보를 읽을 수 없습니다. 940바이트 파일이나 손상된 파일인지 확인하세요.')
    duration = int(duration[1])*3600 + int(duration[2])*60 + float(duration[3])
    fps = re.search(r'(\d+(?:\.\d+)?) fps', video[0])
    size = re.search(r'\b(\d{3,5})x(\d{3,5})\b', video[0])
    rate = float(fps[1]) if fps else 30
    if abs(rate - 29.97) < .002:
        rate = 30000 / 1001
    return {'duration': duration, 'fps': rate, 'width': int(size[1]) if size else 0,
            'height': int(size[2]) if size else 0, 'bytes': Path(path).stat().st_size,
            'video': video[0], 'audio':next((line.strip() for line in text.splitlines() if 'Audio:' in line),''),'has_audio': 'Audio:' in text,
            'warning': '원본에서 TS 패킷 경고가 발견됐습니다. 미리보기와 저장 결과를 확인하세요.' if 'corrupt' in text.lower() else ''}

def jpeg(path, second):
    return command(['-ss', max(0,second), '-i', path, '-map', '0:v:0', '-frames:v', '1',
                    '-vf', FRAME_FILTER, '-pix_fmt','yuvj420p','-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'])

def frame(path, second):
    data = jpeg(path, second)
    im = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if im is None:
        raise ValueError('이 위치의 화면을 읽지 못했습니다. 시간을 조금 옮겨 주세요.')
    return im

def audio_samples(path, start, duration):
    raw = command(['-ss', start, '-i', path, '-t', duration, '-map', '0:a:0', '-vn',
                   '-ac', '1', '-ar', '16000', '-f', 'f32le', 'pipe:1'])
    return np.frombuffer(raw, dtype=np.float32).copy()

def preview(path, start, duration):
    import joined_source
    if joined_source.is_joined(path):joined_source.load(path)
    duration = max(.1, min(60, float(duration)))
    stat = Path(path).stat()
    key = hashlib.sha256(f'{path}|{stat.st_mtime_ns}|{start:.5f}|{duration}'.encode()).hexdigest()[:24]
    target = DATA / 'cache' / f'{key}.mp4'
    if not target.exists():
        temp = target.with_name(f'{key}-{uuid.uuid4().hex}.mp4')
        try:
            command(['-y','-ss',start,'-i',path,'-t',duration,'-map','0:v:0','-map','0:a:0?',
                     '-vf','bwdif=mode=send_frame,scale=960:-2','-c:v','libx264','-preset','ultrafast',
                     '-crf','25','-pix_fmt','yuv420p','-c:a','aac','-b:a','128k','-movflags','+faststart',temp], 180)
            temp.replace(target)
        finally:
            temp.unlink(missing_ok=True)
    return target

class Models:
    def __init__(self):
        missing = [n for n in ('yunet.onnx','sface.onnx','speaker.onnx','silero.onnx') if not (MODELS/n).exists()]
        if missing:
            raise ValueError('분석 모델이 없습니다. 설치 및 실행.cmd를 실행하세요: '+', '.join(missing))
        self.thread_count=None
        self.set_threads()
        self.detector = cv2.FaceDetectorYN.create(str(MODELS/'yunet.onnx'), '', (640,360), .8, .3, 1000)
        self.recognizer = cv2.FaceRecognizerSF.create(str(MODELS/'sface.onnx'), '')

    def set_threads(self):
        threads=resource_policy.ai_threads()
        if self.thread_count==threads:return
        cv2.setNumThreads(threads)
        config=sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(MODELS/'speaker.onnx'),num_threads=threads,provider='cpu')
        self.speaker=sherpa_onnx.SpeakerEmbeddingExtractor(config)
        self.thread_count=threads

    def faces(self, image):
        self.set_threads()
        self.detector.setInputSize((image.shape[1],image.shape[0]))
        _, faces = self.detector.detect(image)
        if faces is None:
            return []
        return sorted(faces, key=lambda f: (-f[2]*f[3],f[0]))

    def face_vector(self, image, face):
        aligned = self.recognizer.alignCrop(image, face)
        return normalized(self.recognizer.feature(aligned).ravel())

    def voice_vector(self, samples):
        self.set_threads()
        stream = self.speaker.create_stream()
        stream.accept_waveform(sample_rate=16000, waveform=np.ascontiguousarray(samples))
        stream.input_finished()
        if not self.speaker.is_ready(stream):
            return None
        return normalized(np.array(self.speaker.compute(stream), dtype=np.float32))

    def speech_intervals(self, samples):
        config = sherpa_onnx.VadModelConfig()
        config.num_threads = resource_policy.ai_threads()
        config.silero_vad.model = str(MODELS/'silero.onnx')
        config.silero_vad.min_silence_duration = .12
        config.silero_vad.min_speech_duration = .15
        config.sample_rate = 16000
        vad = sherpa_onnx.VoiceActivityDetector(config, buffer_size_in_seconds=120)
        intervals = []
        size = config.silero_vad.window_size
        for i in range(0,len(samples),size):
            chunk = samples[i:i+size]
            if len(chunk)<size:
                chunk=np.pad(chunk,(0,size-len(chunk)))
            vad.accept_waveform(chunk)
            while not vad.empty():
                seg=vad.front
                intervals.append((seg.start/16000,(seg.start+len(seg.samples))/16000))
                vad.pop()
        vad.flush()
        while not vad.empty():
            seg=vad.front
            intervals.append((seg.start/16000,min(len(samples)/16000,(seg.start+len(seg.samples))/16000)))
            vad.pop()
        return intervals

_models=None
def models():
    global _models
    if _models is None:
        _models=Models()
    return _models

def normalized(vec):
    return vec / max(1e-9, np.linalg.norm(vec))

def reference_faces(path, second):
    with AI_LOCK:
        model=models()
        im=frame(path,second)
        result=[]
        for index, face in enumerate(model.faces(im)):
            x,y,w,h=map(int,face[:4])
            crop=im[max(0,y-12):min(im.shape[0],y+h+12),max(0,x-12):min(im.shape[1],x+w+12)]
            ok,encoded=cv2.imencode('.jpg',crop)
            if ok:
                result.append({'index':index,'image':'data:image/jpeg;base64,'+base64.b64encode(encoded).decode()})
        return result

def enroll(name,path,face_time,face_index,voice_start,voice_end):
    if not 1.5 <= voice_end-voice_start <= 30:
        raise ValueError('참고 음성은 혼자 말하는 1.5~30초 구간을 선택하세요.')
    info=metadata(path)
    if not 0<=voice_start<voice_end<=info['duration'] or not 0<=face_time<info['duration']:
        raise ValueError('참고 구간이 영상 길이를 벗어났습니다.')
    with AI_LOCK:
        model=models()
        im=frame(path,face_time)
        faces=model.faces(im)
        if not 0<=face_index<len(faces):
            raise ValueError('참고 화면에서 얼굴을 먼저 선택하세요.')
        fv=model.face_vector(im,faces[face_index])
        samples=audio_samples(path,voice_start,voice_end-voice_start)
        if not model.speech_intervals(samples):
            raise ValueError('참고 구간에 음성이 감지되지 않았습니다.')
        voice=model.voice_vector(samples)
        if voice is None:
            raise ValueError('참고 음성이 너무 짧습니다.')
        ident=hashlib.sha256(name.encode()).hexdigest()[:20]
        profile={'id':ident,'name':name,'source':str(path),'face_time':face_time,
                 'voice_start':voice_start,'voice_end':voice_end,'face':fv.tolist(),'voice':voice.tolist(),
                 'created':time.time()}
        save_json(DATA/'profiles'/f'{ident}.json',profile)
        return {'id':ident,'name':name}

def profiles():
    return [durable_storage.read_json(p) for p in (DATA/'profiles').glob('*.json')]

def merge_intervals(intervals,gap=.3):
    out=[]
    for start,end in sorted(intervals):
        if end<=start:
            continue
        if out and start<=out[-1][1]+gap:
            out[-1][1]=max(out[-1][1],end)
        else:
            out.append([start,end])
    return out

def padding_frames(payload):
    """Separate edge settings; old jobs used one value for both edges."""
    legacy=payload.get('padding_frames')
    values=[]
    for key,label,default in (('padding_before_frames','앞 여유',3),('padding_after_frames','뒤 여유',15)):
        value=float(payload.get(key,legacy if legacy is not None else default))
        if not math.isfinite(value) or not value.is_integer() or not 0<=value<=120:
            raise ValueError(f'{label}는 0~120 사이의 정수 프레임으로 입력하세요.')
        values.append(int(value))
    return tuple(values)

def padded_intervals(intervals, foreign, padding_before, padding_after, lower, upper):
    """Padding stops at observed non-target speech. Detection itself remains approximate."""
    result=[]
    for start,end in merge_intervals(intervals):
        a=max(lower,start-padding_before)
        b=min(upper,end+padding_after)
        for fs,fe in foreign:
            if a<fe<=start:
                a=max(a,fe)
            if end<=fs<b:
                b=min(b,fs)
        if b>a:
            result.append([a,b])
    return merge_intervals(result,0)

def candidate_intervals(face_hits, voice_hits, mode='presenter'):
    combined=merge_intervals(face_hits+voice_hits)
    if mode=='face_or_voice':
        return combined
    if mode!='presenter':
        raise ValueError('지원하지 않는 탐색 방식입니다.')
    # An anchor appearance starts the clip; connected voice hits may continue after the shot.
    result=[]
    for a,b in combined:
        starts=[x for x,y in face_hits if x<b and y>a]
        if starts:
            result.append([max(a,min(starts)),b])
    return result

class Cancelled(Exception):
    pass

class Paused(Exception):
    pass

JOBS={}
ACTIVE=threading.Lock()

def job_update(job, **values):
    with LOCK:
        job.update(values)
        save_json(DATA/'jobs'/f"{job['id']}.json", {k:v for k,v in job.items() if k not in ('cancel','pause') and not k.startswith('_')})

def check_cancel(job):
    checkpoint=job.get('_checkpoint')
    if checkpoint:checkpoint(force=bool(job.get('cancel') or job.get('pause')))
    if job.get('pause'):
        raise Paused('중간 저장 후 작업을 멈췄습니다. 이어하기로 계속할 수 있습니다.')
    if job.get('cancel'):
        raise Cancelled('사용자가 작업을 중지했습니다.')

def _start_job(job,work):
    if not ACTIVE.acquire(blocking=False):
        raise ValueError('진행 중인 분석 또는 저장을 먼저 완료하거나 중지하세요.')
    ident=job['id'];payload=job['payload']
    job.update(status='running',cancel=False,pause=False)
    JOBS[ident]=job
    try:job_update(job)
    except Exception:
        ACTIVE.release();raise
    def run():
        try:
            work(job,payload)
            job_update(job,status='complete',progress=100,completed=time.time())
        except Cancelled:
            job_update(job,status='cancelled',message='작업을 중지했습니다. 중간 저장 지점에서 이어할 수 있습니다.')
        except Paused as exc:
            job_update(job,status='paused',message=str(exc))
        except Exception as exc:
            error_file=DATA/'jobs'/f'{ident}.error.log'
            try:
                with error_file.open('a',encoding='utf-8') as log:log.write(time.strftime('%Y-%m-%d %H:%M:%S')+'\n'+traceback.format_exc()+'\n')
            except OSError:pass
            job_update(job,status='error',message=str(exc))
        finally:
            job.pop('_checkpoint',None)
            ACTIVE.release()
    threading.Thread(target=run,daemon=True).start()
    return ident

def create_job(kind,payload,work,ident=None):
    ident=ident or uuid.uuid4().hex
    if not re.fullmatch(r'[a-f0-9]{32}',ident):raise ValueError('잘못된 작업 ID')
    if (DATA/'jobs'/f'{ident}.json').exists():raise ValueError('이미 존재하는 작업 ID')
    job={'id':ident,'kind':kind,'status':'running','progress':0,'message':'준비 중',
         'created':time.time(),'payload':payload,'segments':[],'resumable':True,'schema_version':2}
    return _start_job(job,work)

def checkpoint_path(ident):
    return DATA/'jobs'/f'{ident}.checkpoint.json'

def resume_job(ident,automatic=False):
    job=get_job(ident)
    if job['status']=='running':raise ValueError('이미 진행 중인 작업입니다.')
    if not job.get('can_resume'):raise ValueError('이전 버전 작업에는 중간 저장 내용이 없습니다. 새로 탐색해 주세요.')
    if job['kind'] not in ('analysis','export'):raise ValueError('이어할 수 없는 작업입니다.')
    if automatic and job.get('recovery_attempts',0)>=3:
        job_update(job,status='interrupted',message='복구가 반복되어 자동 재개를 멈췄습니다. 중간 저장 내용은 보존했습니다. 이어하기로 다시 시도하세요.')
        return None
    job['recovery_attempts']=job.get('recovery_attempts',0)+1 if automatic else 0
    for key in ('can_resume','draft'):job.pop(key,None)
    job['message']='중간 저장 지점에서 작업을 복구합니다.'
    return _start_job(job,analyze if job['kind']=='analysis' else export_segments)

def recover_pending():
    for path in sorted((DATA/'jobs').glob('*.json'),key=lambda p:p.stat().st_mtime,reverse=True):
        if not re.fullmatch(r'[a-f0-9]{32}\.json',path.name):continue
        try:
            job=durable_storage.read_json(path)
            if job.get('status')=='running' and job.get('resumable'):
                if resume_job(path.stem,automatic=True):return
        except Exception:
            with (DATA/'recovery-errors.log').open('a',encoding='utf-8') as log:log.write(traceback.format_exc()+'\n')

def get_job(ident):
    if not re.fullmatch(r'[a-f0-9]{32}',ident):
        raise ValueError('잘못된 작업 ID')
    if ident in JOBS:
        with LOCK:job={k:v for k,v in JOBS[ident].items() if k not in ('cancel','pause') and not k.startswith('_')}
    else:
        job=durable_storage.read_json(DATA/'jobs'/f'{ident}.json')
        if job['status']=='running':
            job.update(status='interrupted',message='서버가 종료되어 중단됐습니다. 중간 저장 내용이 있으면 이어할 수 있습니다.')
    job['can_resume']=bool(job.get('resumable') or checkpoint_path(ident).exists()) and job['status'] in ('interrupted','paused','cancelled','error')
    draft=DATA/'jobs'/f'{ident}.draft.json'
    if draft.exists():
        try:job['draft']=durable_storage.read_json(draft)
        except (OSError,ValueError):pass
    return job

def recent_jobs():
    files=sorted((p for p in (DATA/'jobs').glob('*.json') if re.fullmatch(r'[a-f0-9]{32}\.json',p.name)),key=lambda p:p.stat().st_mtime,reverse=True)[:12]
    result=[]
    for path in files:
        try:result.append(get_job(path.stem))
        except (OSError,ValueError):continue
    return result

def editing_history():
    """Use completed work across the full history, not only the twelve displayed jobs."""
    people={}
    last_output=None
    output_time=-1
    for path in (DATA/'jobs').glob('*.json'):
        try:
            job=json.loads(path.read_text(encoding='utf-8'))
            if job.get('status')!='complete' or job.get('kind') not in ('analysis','export'):
                continue
            timestamp=float(job.get('completed',job.get('created',0)))
            if not math.isfinite(timestamp):
                continue
            payload=job.get('payload',{})
            name=job.get('person') or payload.get('person')
            if name:
                people[name]=max(people.get(name,0),timestamp)
            if job['kind']=='export' and payload.get('output') and timestamp>output_time:
                last_output=payload['output'];output_time=timestamp
        except (OSError,ValueError,TypeError):
            continue
    return {'recent_people':people,'last_output':last_output}

def analysis_range(payload,duration):
    start=float(payload.get('start',0))
    if 'end' in payload:
        end=float(payload['end'])
    else:
        length=float(payload.get('duration',0))
        if not math.isfinite(length) or length<0:
            raise ValueError('분석 길이를 확인하세요.')
        end=min(duration,start+length) if length>0 else duration
    if not math.isfinite(start+end) or not 0<=start<end<=duration:
        raise ValueError('탐색 시작·끝을 원본 길이 안에서 순서대로 지정하세요.')
    if end-start<2:
        raise ValueError('분석 구간은 최소 2초가 필요합니다.')
    return start,end

def analyze(job,payload):
    from analysis_work import analyze as run_analysis
    return run_analysis(job,payload)


def safe_filename(name):
    name=re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip(' .')[:120]
    if not name:
        raise ValueError('파일 이름이 비어 있습니다.')
    return name

def export_start_number(payload):
    raw=payload.get('start_number',1)
    try:value=float(raw)
    except (TypeError,ValueError):value=float('nan')
    if isinstance(raw,bool) or not math.isfinite(value) or not value.is_integer() or not 1<=value<=9999:
        raise ValueError('저장 시작 번호는 1~9999 사이의 정수로 입력하세요.')
    start=int(value)
    segments=payload.get('segments',[])
    if isinstance(segments,list) and start+len(segments)-1>9999:
        raise ValueError('마지막 파일 번호가 9999를 넘습니다. 시작 번호를 낮춰 주세요.')
    return start


def export_filename_prefix(payload):
    if 'filename_prefix' not in payload:
        return safe_filename(Path(payload['path']).stem+' '+payload.get('person','편집'))
    prefix=payload['filename_prefix']
    if not isinstance(prefix,str):raise ValueError('저장 파일명을 입력하세요.')
    prefix=prefix.strip()
    if not prefix or len(prefix.encode('utf-16-le'))//2>160:
        raise ValueError('저장 파일명은 1~160자 안에서 입력하세요.')
    if re.search(r'[<>:"/\\|?*\x00-\x1f]',prefix) or prefix.endswith('.'):
        raise ValueError('저장 파일명에는 경로 구분자나 <>:"/\\|?* 문자를 쓸 수 없습니다.')
    return prefix


def export_conflicts(payload):
    """Check names in the chosen folder and our immediate export subfolders."""
    start=export_start_number(payload);prefix=export_filename_prefix(payload)
    segments=payload.get('segments',[])
    if not isinstance(segments,list) or not 1<=len(segments)<=1000:
        raise ValueError('저장할 구간을 1개 이상 선택하세요. 한 번에 최대 1,000개입니다.')
    output=Path(payload['output']).resolve()
    names={f'{prefix} {start+i:04d}.ts' for i in range(len(segments))}
    folders=[output]
    if output.exists():
        folders += [p for p in output.iterdir() if re.fullmatch(r'\d{8}_\d{6}_[0-9a-f]{6}',p.name) and p.is_dir() and not p.is_symlink()]
    found=[]
    for folder in folders:
        if not folder.exists():continue
        for entry in folder.iterdir():
            if entry.name in names and entry.is_file():
                stat=entry.stat();found.append((str(entry),stat.st_size,stat.st_mtime_ns))
    found.sort()
    key=hashlib.sha256(json.dumps(found,ensure_ascii=False).encode()).hexdigest() if found else ''
    return {'count':len(found),'paths':[p[0] for p in found[:50]],'key':key}


def accurate_video_codec(fps):
    # Short, closed GOPs let TS players recover even near the end of a clip.
    interval=str(max(1,round(float(fps))))
    return ['-vf','bwdif=mode=send_frame','-c:v','libx264','-preset','veryfast','-crf','18',
            '-g',interval,'-keyint_min',interval,'-sc_threshold','0',
            '-x264-params','repeat-headers=1:open-gop=0','-pix_fmt','yuv420p',
            '-c:a','ac3','-b:a','384k']


def commit_export(part,dest):
    # Windows rename is exclusive. POSIX rename would silently replace dest.
    if os.name=='nt':part.rename(dest)
    else:os.link(part,dest);part.unlink()


def export_segments(job,payload):
    from export_media import ExportSource,encode_clip
    start_number=export_start_number(payload)
    path=payload['path']
    source=ExportSource(path);info=source.info
    segments=payload['segments']
    if not segments or len(segments)>1000:
        raise ValueError('저장할 구간을 1개 이상 선택하세요. 한 번에 최대 1,000개입니다.')
    validated=[]
    audio_bounds=[]
    audio_muted=[]
    for seg in segments:
        a,b=float(seg['start']),float(seg['end'])
        if not math.isfinite(a+b) or not 0<=a<b<=info['duration']+.05:
            raise ValueError('저장 구간이 영상 범위를 벗어났습니다.')
        b=min(b,info['duration'])
        validated.append((a,b))
        aa=float(seg.get('audio_start',a));ab=float(seg.get('audio_end',b))
        if not math.isfinite(aa+ab) or not a<=aa<ab<=b:
            raise ValueError('음성 범위는 저장할 영상 구간 안에 있어야 합니다.')
        audio_bounds.append([aa,ab])
        audio_muted.append(bool(seg.get('audio_muted',False)))
    prefix=export_filename_prefix(payload)
    mode=payload.get('mode','accurate')
    if mode not in ('accurate','copy'):
        raise ValueError('지원하지 않는 저장 방식입니다.')
    if mode=='copy' and (any(audio_muted) or any(bounds!=list(video) for bounds,video in zip(audio_bounds,validated))):
        raise ValueError('여유 화면의 다른 목소리를 음소거하려면 정확히 자르기를 선택하세요.')
    stat=Path(path).stat()
    identity={'bytes':stat.st_size,'modified':stat.st_mtime_ns}
    if job.get('source_identity') and job['source_identity']!=identity:
        raise ValueError('원본 영상이 변경되어 저장을 이어할 수 없습니다.')
    output=Path(payload['output']).resolve()
    folder=Path(job['output']).resolve() if job.get('output') else output/(time.strftime('%Y%m%d_%H%M%S')+'_'+job['id'][:6])
    if folder.parent!=output or not folder.name.endswith('_'+job['id'][:6]):
        raise ValueError('저장 작업 폴더가 일치하지 않습니다.')
    folder.mkdir(parents=True,exist_ok=bool(job.get('output')))
    manifest={'source':path,'source_bytes':info['bytes'],'person':payload.get('person'),
              'mode':mode,'start_number':start_number,'filename_prefix':prefix,'audio_bounds':audio_bounds,'audio_muted':audio_muted,'clips':[],'status':'running'}
    record=folder/'manifest.json'
    if record.exists():
        manifest=durable_storage.read_json(record)
        if manifest.get('source')!=path or manifest.get('mode')!=mode or manifest.get('start_number',1)!=start_number:
            raise ValueError('기존 저장 작업과 원본, 저장 방식 또는 시작 번호가 다릅니다.')
        legacy_prefix=safe_filename(Path(path).stem+' '+payload.get('person','편집'))
        if manifest.get('filename_prefix',legacy_prefix)!=prefix:
            raise ValueError('기존 저장 작업과 파일명이 다릅니다. 새 저장 작업으로 시작하세요.')
        if manifest.get('audio_bounds',[list(x) for x in validated])!=audio_bounds:
            raise ValueError('기존 저장 작업과 음성 범위가 다릅니다.')
        if manifest.get('audio_muted',[False]*len(validated))!=audio_muted:
            raise ValueError('기존 저장 작업과 음소거 설정이 다릅니다.')
    completed=set()
    for legacy_index,clip in enumerate(manifest['clips']):
        index=clip.get('segment_index',legacy_index)
        if not isinstance(index,int) or not 0<=index<len(validated) or index in completed or [clip['start'],clip['end']]!=list(validated[index]):
            raise ValueError('기존 저장 구간과 요청이 다릅니다.')
        complete=Path(clip['path'])
        if complete.name!=f'{prefix} {start_number+index:04d}.ts' or complete.parent.resolve()!=folder or not complete.exists() or complete.stat().st_size!=clip['bytes']:
            raise ValueError('이미 저장한 파일을 확인할 수 없습니다. 기존 파일을 보존하고 작업을 멈췄습니다.')
        completed.add(index)
    for skipped in manifest.setdefault('skipped',[]):
        index=skipped['segment_index']
        if not isinstance(index,int) or not 0<=index<len(validated) or index in completed or [skipped['start'],skipped['end']]!=list(validated[index]):
            raise ValueError('기존 저장 구간과 요청이 다릅니다.')
        completed.add(index)
    source.remember(manifest.get('unavailable_sources',[]))
    def save_export_progress():
        manifest['unavailable_sources']=list(source.blocked.values())
        save_json(record,manifest)
        job_update(job,saved_at=time.time(),saved_clips=len(manifest['clips']),skipped_clips=len(manifest['skipped']),
                   unavailable_sources=manifest['unavailable_sources'],checkpoint_stage='export')
    manifest['status']='running';save_export_progress()
    job_update(job,output=str(folder),source_identity=identity)
    try:
        for i,(a,b) in enumerate(validated,1):
            if i-1 in completed:continue
            check_cancel(job)
            number=start_number+i-1
            dest=folder/f'{prefix} {number:04d}.ts'
            part=folder/f'{prefix} {number:04d}.partial.ts'
            if dest.exists():
                # Final names are only committed after ffmpeg succeeds; recover a rename before manifest commit.
                if dest.stat().st_size<1024:raise ValueError('기존 저장 파일이 비어 있습니다.')
                recovered=manifest.get('pending_clip',{})
                if recovered.get('segment_index')!=i-1:recovered={}
                manifest['clips'].append({**recovered,'segment_index':i-1,'path':str(dest),'start':a,'end':b,'bytes':dest.stat().st_size})
                manifest.pop('pending_clip',None);save_export_progress();continue
            part.unlink(missing_ok=True)
            aa,ab=audio_bounds[i-1]
            playlist=folder/f'.input-{number:04d}.ffconcat'
            try:
                window=encode_clip(job,source,a,b,aa,ab,audio_muted[i-1],mode,part,playlist,
                                   100*(i-1)/len(validated),f'{i} / {len(validated)} 구간 저장 중')
                if not window['ranges']:
                    manifest.pop('pending_clip',None)
                    manifest['skipped'].append({'segment_index':i-1,'number':number,'start':a,'end':b,'reason':'사용 가능한 원본 buffer 없음'})
                    save_export_progress();continue
                clip={'segment_index':i-1,'path':str(dest),'start':a,'end':b,
                      'source_ranges':window['ranges'],'saved_duration':window['duration'],'bytes':part.stat().st_size}
                manifest['pending_clip']=clip;save_json(record,manifest)
                commit_export(part,dest)
                manifest['clips'].append(clip);manifest.pop('pending_clip',None);save_export_progress()
            finally:part.unlink(missing_ok=True)
        manifest['status']='complete'
        partial=sum(c.get('saved_duration',c['end']-c['start'])<c['end']-c['start']-.001 for c in manifest['clips'])
        message=f'{len(manifest["clips"])}개 파일 저장 완료'
        if manifest['unavailable_sources']:
            message+=f' · 원본 buffer {len(manifest["unavailable_sources"])}개 누락·변경 (구간 {len(manifest["skipped"])}개 건너뜀, {partial}개는 남은 부분만 저장)'
        job_update(job,message=message,files=manifest['clips'],partial_clips=partial)
    except Exception:
        manifest['status']='interrupted'
        raise
    finally:
        save_json(folder/'manifest.json',manifest)
