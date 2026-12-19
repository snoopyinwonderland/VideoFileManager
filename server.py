"""Single-user browser application, bound exclusively to localhost."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse
import json
import math
import mimetypes
import os
import re
import secrets
import socket
import sys
import subprocess
import threading
import webbrowser
import time
import uuid
import faulthandler
import durable_storage

import engine

BASE=Path(__file__).resolve().parent
PORT=8766
INSTANCE=secrets.token_hex(12)
TOKEN=secrets.token_urlsafe(32)
ARCHIVE_ROOTS=[Path(p) for p in json.loads((BASE/'archive_roots.json').read_text(encoding='utf-8'))] if (BASE/'archive_roots.json').exists() else []
QUICK_FOLDERS=[BASE,Path('W:/TV'),Path('U:/TV'),Path('Q:/TV')]
QUICK_FOLDERS += [p for p in ARCHIVE_ROOTS if not any(p==root or root in p.parents for root in QUICK_FOLDERS)]
VIDEO_EXT={'.ts','.tts','. ts','.mp4','.mkv','.mpg','.mpeg','.m2ts','.tvjoin'}
catalog=json.loads((BASE/'video_classification.json').read_text(encoding='utf-8')) if (BASE/'video_classification.json').exists() else []
counts=json.loads((BASE/'person_counts.json').read_text(encoding='utf-8')) if (BASE/'person_counts.json').exists() else {'people':[]}
THRESHOLDS_FILE=engine.DATA/'thresholds.json'
UI_SETTINGS_FILE=engine.DATA/'ui_settings.json'
PICKER_LOCK=threading.Lock()
PICKER_PROCESS=None
QUEUE=None


def queue_manager():
    global QUEUE
    with engine.LOCK:
        if QUEUE is None:
            from analysis_queue import AnalysisQueue
            QUEUE=AnalysisQueue(engine.DATA/'analysis_queue.json')
    return QUEUE


def queue_records(data):
    paths=data.get('paths')
    if not isinstance(paths,list) or not 1<=len(paths)<=100:
        raise ValueError('한 번에 영상 1~100개를 추가하세요.')
    profiles={p['id']:p for p in engine.profiles()}
    profile=str(data.get('profile','auto'))
    if not profiles or (profile!='auto' and profile not in profiles):
        raise ValueError('대상 인물의 참고 얼굴·음성을 먼저 등록하세요.')
    settings=data.get('settings',{})
    mode=settings.get('analysis_mode','presenter')
    if mode not in ('presenter','face_or_voice'):raise ValueError('지원하지 않는 탐색 방식입니다.')
    before,after=engine.padding_frames(settings)
    options={'analysis_mode':mode,'padding_before_frames':before,'padding_after_frames':after}
    range_mode=data.get('range_mode','full')
    if range_mode=='full':options.update(start=0,duration=0)
    elif range_mode=='current':
        options.update(start=number(settings,'start'),end=number(settings,'end'))
        if options['end']-options['start']<2:raise ValueError('끝 위치는 시작보다 최소 2초 뒤여야 합니다.')
    else:raise ValueError('지원하지 않는 대기열 탐색 범위입니다.')
    thresholds=saved_thresholds()
    return [{'path':str(allowed_path(path)), 'profile':profile,
             'person':'자동 추정' if profile=='auto' else profiles[profile]['name'],
             'options':options,'thresholds':thresholds,'range_mode':range_mode} for path in paths]

def saved_thresholds():
    with engine.LOCK:
        return durable_storage.read_json(THRESHOLDS_FILE) if THRESHOLDS_FILE.exists() else {}

def save_thresholds(data):
    name=str(data.get('name','')).strip()
    if not name or len(name)>40:
        raise ValueError('인물 이름은 1~40자로 입력하세요.')
    values={key:number(data,key,minimum=.1,maximum=1) for key in ('face_threshold','voice_threshold')}
    with engine.LOCK:
        records=saved_thresholds()
        records[name]=values
        engine.save_json(THRESHOLDS_FILE,records)
    return values

def ui_settings():
    with engine.LOCK:
        return durable_storage.read_json(UI_SETTINGS_FILE) if UI_SETTINGS_FILE.exists() else {}


def remember_review(ident):
    if not isinstance(ident,str) or not re.fullmatch(r'[a-f0-9]{32}',ident):return
    with engine.LOCK:
        engine.save_json(engine.DATA/'review_state.json',{'id':ident,'updated':time.time()})


def last_review():
    path=engine.DATA/'review_state.json'
    with engine.LOCK:
        if path.exists():return durable_storage.read_json(path).get('id')


def save_draft(data):
    ident=str(data.get('id',''))
    job=engine.get_job(ident)
    if job['kind']!='analysis' or job['status']!='complete':
        raise ValueError('완료된 탐색의 구간만 수정할 수 있습니다.')
    segments=data.get('segments')
    if not isinstance(segments,list) or len(segments)>1000:
        raise ValueError('수정할 구간은 최대 1,000개입니다.')
    duration=job['info']['duration']
    values=[]
    for segment in segments:
        start=number(segment,'start',maximum=duration)
        end=number(segment,'end',maximum=duration)
        if start>=end:raise ValueError('시작은 끝보다 앞서야 합니다.')
        values.append({'start':start,'end':end,'selected':bool(segment.get('selected',True)),
                       'reason':str(segment.get('reason','직접 추가'))[:80],
                       'review':True,'edge_warning':bool(segment.get('edge_warning',False))})
        if 'audio_start' in segment and 'audio_end' in segment:
            aa=number(segment,'audio_start',maximum=duration)
            ab=number(segment,'audio_end',maximum=duration)
            aa=max(start,aa);ab=min(end,ab)
            values[-1].update(audio_start=aa if aa<ab else start,audio_end=ab if aa<ab else end,
                              audio_muted=bool(segment.get('audio_muted')) or aa>=ab)
        elif segment.get('audio_muted'):
            values[-1].update(audio_start=start,audio_end=end,audio_muted=True)
    draft={'segments':values,'updated':time.time()}
    if 'filename_prefix' in data:
        draft['filename_prefix']=engine.export_filename_prefix({'filename_prefix':data['filename_prefix']})
    elif 'filename_prefix' in job.get('draft',{}):
        draft['filename_prefix']=job['draft']['filename_prefix']
    with engine.LOCK:engine.save_json(engine.DATA/'jobs'/f'{ident}.draft.json',draft)
    remember_review(ident)
    return draft

def manual_review(data):
    """Give manual cuts the same durable review identity as automatic candidates."""
    path=str(allowed_path(data['path']))
    info=engine.metadata(path,allow_unavailable=True)
    ident=uuid.uuid4().hex
    job={'id':ident,'kind':'analysis','status':'complete','progress':100,'message':'직접 지정한 편집 구간',
         'created':time.time(),'completed':time.time(),'person':str(data.get('person','편집'))[:40],
         'payload':{'path':path,'person':str(data.get('person','편집'))[:40],'start':0,'end':info['duration'],
                    'analysis_mode':'presenter','manual':True},
         'info':info,'segments':[],'range':[0,info['duration']],'resumable':False,'schema_version':2}
    with engine.LOCK:
        engine.save_json(engine.DATA/'jobs'/f'{ident}.json',job)
    try:
        draft=save_draft({'id':ident,'segments':data.get('segments',[])})
        job['segments']=draft['segments']
        engine.save_json(engine.DATA/'jobs'/f'{ident}.json',job)
    except Exception:
        (engine.DATA/'jobs'/f'{ident}.json').unlink(missing_ok=True)
        raise
    return {'id':ident}

def save_ui_settings(data):
    updates={}
    if 'output' in data:
        updates['output']=str(allowed_path(data['output'],exists=False,directory=True))
    padding_keys=('padding_before_frames','padding_after_frames')
    for key in padding_keys:
        if key in data:
            # Validate each supplied edge before writing any part of the update.
            validated=engine.padding_frames({key:data[key]})
            updates[key]=validated[padding_keys.index(key)]
    with engine.LOCK:
        values=ui_settings()
        values.update(updates)
        engine.save_json(UI_SETTINGS_FILE,values)
    return values

def allowed_path(value, exists=True, directory=False):
    raw=str(value).strip().strip('"')
    if re.fullmatch(r'[A-Za-z]:',raw):
        raw+='\\'
    p=Path(raw).expanduser()
    if not p.is_absolute():
        raise ValueError('드라이브 문자를 포함한 전체 경로를 입력하세요.')
    p=p.resolve()
    if not directory and p.suffix.lower()=='.tvjoin' and p.parent!=(engine.DATA/'sources').resolve():
        raise ValueError('저장된 연결 영상 목록을 선택하세요.')
    if not directory and p.suffix.lower() not in VIDEO_EXT:
        raise ValueError('지원하는 영상 파일을 선택하세요.')
    if exists and not p.exists():
        raise ValueError('경로가 없습니다: '+str(p))
    if exists and directory and not p.is_dir():
        raise ValueError('폴더를 선택하세요.')
    if exists and not directory and not p.is_file():
        raise ValueError('지원하는 영상 파일을 선택하세요.')
    return p

def drive_roots():
    if os.name!='nt':
        return [Path('/')]
    import ctypes
    mask=ctypes.windll.kernel32.GetLogicalDrives()
    return [Path(f'{chr(65+i)}:/') for i in range(26) if mask & (1<<i)]

def browse_directory(value,search=''):
    search=search.casefold()
    if not str(value).strip():
        entries=[{'name':str(p),'path':str(p),'directory':True,'bytes':0} for p in drive_roots() if search in str(p).casefold()]
        return {'entries':entries,'total':len(entries),'path':'','parent':None,'computer':True}
    path=allowed_path(value,directory=True)
    matches=[]
    with os.scandir(path) as entries:
        for entry in entries:
            if search not in entry.name.casefold():
                continue
            try:
                directory=entry.is_dir()
                if directory or Path(entry.name).suffix.lower() in VIDEO_EXT:
                    matches.append((entry,directory))
            except OSError:
                continue
    matches.sort(key=lambda row:(not row[1],row[0].name.casefold()))
    result=[]
    for entry,directory in matches[:300]:
        try:
            result.append({'name':entry.name,'path':entry.path,'directory':directory,
                           'bytes':0 if directory else entry.stat().st_size})
        except OSError:
            continue
    return {'entries':result,'total':len(matches),'path':str(path),'parent':str(path.parent) if path.parent!=path else '',
            'computer':False}

def pick_folder(initial):
    global PICKER_PROCESS
    if os.name!='nt':
        raise ValueError('Windows 폴더 선택은 Windows에서 사용할 수 있습니다.')
    if not PICKER_LOCK.acquire(blocking=False):
        raise ValueError('이미 열린 Windows 폴더 선택 창을 먼저 닫으세요.')
    try:
        script=(BASE/'folder_picker.ps1').read_text(encoding='utf-8')
        process=subprocess.Popen(['powershell.exe','-NoProfile','-STA','-Command',script],stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE,stderr=subprocess.PIPE,creationflags=engine.HIDDEN)
        PICKER_PROCESS=process
        try:
            out,err=process.communicate(json.dumps({'path':initial},ensure_ascii=False).encode('utf-8'),timeout=600)
        except subprocess.TimeoutExpired:
            process.kill();process.communicate()
            raise ValueError('폴더 선택 시간이 만료됐습니다. 다시 열어 주세요.')
        if process.returncode:
            raise ValueError('Windows 폴더 선택 창을 열지 못했습니다. 폴더 경로를 직접 입력해 주세요.')
        result=json.loads(out.decode('utf-8-sig'))
        if not result.get('cancelled'):
            result['path']=str(allowed_path(result['path'],directory=True))
        return result
    finally:
        PICKER_PROCESS=None;PICKER_LOCK.release()

def number(data,key,default=0,minimum=0,maximum=1e8):
    value=float(data.get(key,default))
    if not math.isfinite(value) or not minimum<=value<=maximum:
        raise ValueError(f'{key} 값이 범위를 벗어났습니다.')
    return value

class Handler(BaseHTTPRequestHandler):
    server_version='TV-Cutter/1.0'
    def log_message(self, fmt, *args):
        if len(args)>1 and str(args[1]) not in ('200','206'):
            super().log_message(fmt,*args)

    def headers_for(self,status,kind,length):
        self.send_response(status)
        self.send_header('Content-Type',kind)
        self.send_header('Content-Length',str(length))
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; media-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")

    def json(self,value,status=200):
        raw=json.dumps(value,ensure_ascii=False).encode()
        self.headers_for(status,'application/json; charset=utf-8',len(raw))
        self.end_headers(); self.wfile.write(raw)

    def guard(self,token=False):
        host=self.headers.get('Host','')
        if host not in (f'127.0.0.1:{PORT}',f'localhost:{PORT}'):
            raise PermissionError('localhost 요청만 허용합니다.')
        origin=self.headers.get('Origin')
        if origin and origin not in (f'http://127.0.0.1:{PORT}',f'http://localhost:{PORT}'):
            raise PermissionError('다른 사이트의 요청은 허용하지 않습니다.')
        if token and not secrets.compare_digest(self.headers.get('X-Local-Token',''),TOKEN):
            raise PermissionError('화면을 새로 고친 뒤 다시 시도하세요.')

    def do_GET(self):
        try:
            self.guard()
            url=urlparse(self.path)
            q={k:v[0] for k,v in parse_qs(url.query).items()}
            route=url.path
            if route=='/api/health':
                self.json({'application':'tv-cutter','status':'ready','pid':os.getpid(),'instance':INSTANCE,
                           'supervisor_pid':int(os.environ.get('TV_CUTTER_SUPERVISOR_PID','0'))})
                return
            if route=='/api/state':
                history=engine.editing_history()
                settings=ui_settings()
                self.json({'application':'tv-cutter','token':TOKEN,'people':[{'name':p['name'],'files':p['files']} for p in counts['people']],
                           'profiles':[{'id':p['id'],'name':p['name'],'source':p['source']} for p in engine.profiles()],
                           'thresholds':saved_thresholds(),
                           'last_review':last_review(),
                           'recent_people':history['recent_people'],
                           'archive_roots':[str(r) for r in ARCHIVE_ROOTS],
                           'native_folder_picker':os.name=='nt',
                           'background_policy':engine.resource_policy.status(),
                           'features':{'person_guess':True,'analysis_queue':True,'queue_explicit_start':True,'export_start_number':True,'export_filename_prefix':True,'timeline':True,'export_conflicts':True,'edit_learning':True,'joined_source':True,'padding_preferences':True,'skip_unavailable_buffers':True,'review_persistence':True},
                           'queue':queue_manager().snapshot(),
                           'roots':[str(r) for r in QUICK_FOLDERS], 'jobs':engine.recent_jobs(),
                           'ready':all((engine.MODELS/n).exists() for n in ('sface.onnx','yunet.onnx','speaker.onnx','silero.onnx')),
                           'default_source':'',
                           'padding':dict(zip(('padding_before_frames','padding_after_frames'),engine.padding_frames(settings))),
                           'padding_saved':all(key in settings for key in ('padding_before_frames','padding_after_frames')),
                           'default_output':settings.get('output') or history['last_output'] or str(BASE/'exports')})
                return
            if route.startswith('/api/'):
                self.guard(True)
            if route=='/api/browse':
                self.json(browse_directory(q.get('path',''),q.get('search','')))
            elif route=='/api/samples':
                name=q.get('name','')
                matches=[r for r in catalog if name in r.get('people',[]) and r['bytes']>100000]
                archive=q.get('root','').casefold()
                if archive:
                    matches=[r for r in matches if r['root'].casefold()==archive]
                def sample_order(r):
                    n=re.search(r'(\d{4})\.[^.]*$',r['name'])
                    sequence=int(n[1]) if n else 9999
                    return (r['label']!=name,not r.get('numbered'),-int(r['date'] or 0),sequence!=3,sequence<2,r['bytes']>200000000,r['name'])
                matches.sort(key=sample_order)
                search=q.get('search','').casefold()
                self.json([{'path':r['path'],'name':r['name'],'bytes':r['bytes']} for r in matches if search in r['name'].casefold()][:100])
            elif route=='/api/job':
                self.json({**engine.get_job(q['id']),'background_policy':engine.resource_policy.status()})
            elif route=='/api/queue':
                self.json(queue_manager().snapshot())
            elif route=='/api/metadata':
                self.json(engine.metadata(allowed_path(q['path']),allow_unavailable=q.get('allow_unavailable')=='1'))
            elif route.startswith('/media/'):
                name=route.removeprefix('/media/')
                if not re.fullmatch(r'[a-f0-9]{24}\.mp4',name): raise ValueError('잘못된 미리보기 경로')
                self.file(engine.DATA/'cache'/name,media=True)
            else:
                names={'/':'index.html','/app.js':'app.js','/style.css':'style.css',
                       '/timeline.js':'timeline.js','/timeline-model.js':'timeline-model.js','/timeline.css':'timeline.css'}
                if route not in names:
                    self.json({'error':'찾을 수 없습니다.'},404); return
                self.file(BASE/'web'/names[route])
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError): pass
        except PermissionError as exc: self.json({'error':str(exc)},403)
        except Exception as exc: self.json({'error':str(exc)},400)

    def file(self,path,media=False):
        size=path.stat().st_size
        start,end=0,size-1
        partial=False
        if media and self.headers.get('Range'):
            m=re.fullmatch(r'bytes=(\d*)-(\d*)',self.headers['Range'])
            if not m: raise ValueError('잘못된 byte range')
            if m[1]:
                start=int(m[1]); end=min(size-1,int(m[2])) if m[2] else size-1
            elif m[2]: start=max(0,size-int(m[2]))
            if start>end or start>=size:
                self.send_response(416); self.send_header('Content-Range',f'bytes */{size}'); self.end_headers(); return
            partial=True
        self.headers_for(206 if partial else 200,mimetypes.guess_type(path)[0] or 'application/octet-stream',end-start+1)
        if media: self.send_header('Accept-Ranges','bytes')
        if partial: self.send_header('Content-Range',f'bytes {start}-{end}/{size}')
        self.end_headers()
        with path.open('rb') as src:
            src.seek(start); remaining=end-start+1
            while remaining:
                chunk=src.read(min(262144,remaining))
                if not chunk: break
                self.wfile.write(chunk); remaining-=len(chunk)

    def do_POST(self):
        try:
            self.guard(True)
            length=int(self.headers.get('Content-Length',0))
            if length>1024*1024: raise ValueError('요청이 너무 큽니다.')
            data=json.loads(self.rfile.read(length))
            route=urlparse(self.path).path
            if route in ('/api/preview','/api/frame','/api/faces','/api/enroll','/api/analyze','/api/export','/api/export-check','/api/guess-person'):
                data['path']=str(allowed_path(data['path']))
            if route=='/api/thresholds':
                self.json(save_thresholds(data))
            elif route=='/api/ui-settings':
                self.json(save_ui_settings(data))
            elif route=='/api/performance':
                self.json(engine.resource_policy.set_mode(data.get('mode','')))
            elif route=='/api/queue/add':
                records=queue_records(data)
                save_ui_settings({key:records[0]['options'][key] for key in ('padding_before_frames','padding_after_frames')})
                self.json(queue_manager().add(records))
            elif route=='/api/queue/control':
                self.json(queue_manager().control(str(data.get('command',''))))
            elif route=='/api/queue/item':
                profile=data.get('profile');name=None
                if data.get('command')=='person':
                    profiles={p['id']:p for p in engine.profiles()}
                    if profile!='auto' and profile not in profiles:raise ValueError('등록된 대상 인물을 선택하세요.')
                    name='자동 추정' if profile=='auto' else profiles[profile]['name']
                self.json(queue_manager().update(str(data.get('id','')),str(data.get('command','')),profile,name))
            elif route=='/api/review-current':
                current=engine.get_job(str(data.get('id','')))
                if current['kind']!='analysis' or current['status']!='complete':raise ValueError('완료된 편집 목록을 선택하세요.')
                remember_review(current['id']);self.json({'ok':True})
            elif route=='/api/resume':
                ident=engine.resume_job(str(data.get('id','')))
                resumed=engine.get_job(ident)
                if resumed['kind']=='export' and resumed['payload'].get('analysis_id'):remember_review(resumed['payload']['analysis_id'])
                self.json({'id':ident})
            elif route=='/api/draft':
                self.json(save_draft(data))
            elif route=='/api/manual-review':
                self.json(manual_review(data))
            elif route=='/api/waveform':
                import timeline_audio
                self.json(timeline_audio.waveform(str(allowed_path(data['path'])),number(data,'start'),
                          number(data,'duration',60,.05,120),int(number(data,'bins',1200,20,2400))))
            elif route=='/api/pick-folder':
                self.json(pick_folder(str(data.get('path',''))))
            elif route=='/api/preview':
                start=number(data,'start'); duration=number(data,'duration',20,.1,60)
                target=engine.preview(data['path'],start,duration)
                self.json({'url':'/media/'+target.name,'start':start,'duration':duration})
            elif route=='/api/frame':
                raw=engine.jpeg(data['path'],number(data,'time'))
                self.headers_for(200,'image/jpeg',len(raw)); self.end_headers(); self.wfile.write(raw)
            elif route=='/api/faces':
                if engine.ACTIVE.locked(): raise ValueError('진행 중인 작업을 마친 뒤 참고 얼굴을 선택하세요.')
                self.json(engine.reference_faces(data['path'],number(data,'time')))
            elif route=='/api/guess-person':
                import person_guess
                end=number(data,'end') if 'end' in data else None
                self.json(person_guess.guess(data['path'],number(data,'start'),end,saved_thresholds()))
            elif route=='/api/enroll':
                if engine.ACTIVE.locked(): raise ValueError('진행 중인 작업을 마친 뒤 등록하세요.')
                name=str(data['name']).strip()
                if not name or len(name)>40: raise ValueError('인물 이름은 1~40자로 입력하세요.')
                if data.get('solo_confirmed') is not True: raise ValueError('참고 음성에 대상 인물만 말하는지 확인해 주세요.')
                self.json(engine.enroll(name,data['path'],number(data,'face_time'),int(data['face_index']),
                                       number(data,'voice_start'),number(data,'voice_end')))
            elif route=='/api/analyze':
                data['analysis_mode']=data.get('analysis_mode','presenter')
                if data['analysis_mode'] not in ('presenter','face_or_voice'):
                    raise ValueError('지원하지 않는 탐색 방식입니다.')
                for key,default,lo,hi in [('start',0,0,1e8),('duration',0,0,1e8),('face_threshold',.42,.1,1),('voice_threshold',.8,.1,1)]:
                    data[key]=number(data,key,default,lo,hi)
                data['padding_before_frames'],data['padding_after_frames']=engine.padding_frames(data)
                if 'end' in data:
                    data['end']=number(data,'end')
                    if data['end']-data['start']<2:
                        raise ValueError('끝 위치는 시작보다 최소 2초 뒤여야 합니다.')
                save_ui_settings({key:data[key] for key in ('padding_before_frames','padding_after_frames')})
                self.json({'id':engine.create_job('analysis',data,engine.analyze)})
            elif route=='/api/edit-learning':
                import edit_learning
                self.json(edit_learning.handle(data))
            elif route=='/api/join':
                import joined_source
                if engine.ACTIVE.locked():raise ValueError('진행 중인 작업을 마친 뒤 연결하세요.')
                paths=data.get('paths')
                if not isinstance(paths,list) or not 2<=len(paths)<=100:raise ValueError('연결할 영상 2~100개를 선택하세요.')
                self.json(joined_source.create([str(allowed_path(path)) for path in paths]))
            elif route in ('/api/export','/api/export-check'):
                data['start_number']=engine.export_start_number(data)
                if 'filename_prefix' in data:data['filename_prefix']=engine.export_filename_prefix(data)
                data['output']=str(allowed_path(data['output'],exists=False,directory=True))
                conflicts=engine.export_conflicts(data)
                if route=='/api/export-check':self.json(conflicts)
                else:
                    if data.get('review_confirmed') is not True: raise ValueError('저장할 구간의 경계를 확인해 주세요.')
                    if conflicts['count'] and data.get('confirmed_conflicts')!=conflicts['key']:
                        raise ValueError('같은 이름의 파일이 있습니다. 저장 버튼을 다시 눌러 확인하세요. 기존 파일은 유지됩니다.')
                    ident=engine.create_job('export',data,engine.export_segments)
                    if data.get('analysis_id'):remember_review(data['analysis_id'])
                    self.json({'id':ident})
            elif route=='/api/cancel':
                ident=data['id']
                if ident in engine.JOBS: engine.JOBS[ident]['cancel']=True
                self.json({'ok':True})
            elif route=='/api/shutdown':
                queue_manager().close()
                try:
                    supervisor=durable_storage.read_json(engine.DATA/'supervisor.json')
                    if supervisor.get('port')==PORT:
                        durable_storage.write_json(engine.DATA/'supervisor-stop.json',{'nonce':supervisor['nonce'],'requested':time.time()})
                except (OSError,ValueError,KeyError):pass
                picker=PICKER_PROCESS
                if picker and picker.poll() is None:
                    try: picker.terminate()
                    except OSError: pass
                for job in engine.JOBS.values():
                    if job.get('status')=='running':job['pause']=True
                self.json({'ok':True})
                def shutdown_when_idle():
                    # Let workers stop their own ffmpeg child processes before Python exits.
                    with engine.ACTIVE:
                        self.server.shutdown()
                threading.Thread(target=shutdown_when_idle,daemon=True).start()
            else: self.json({'error':'지원하지 않는 요청'},404)
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError): pass
        except PermissionError as exc: self.json({'error':str(exc)},403)
        except Exception as exc: self.json({'error':str(exc)},400)

class LocalServer(ThreadingHTTPServer):
    allow_reuse_address=False

    def server_bind(self):
        if hasattr(socket,'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
        super().server_bind()

def main():
    faulthandler.enable(all_threads=True)
    engine.resource_policy.configure_background()
    try: server=LocalServer(('127.0.0.1',PORT),Handler)
    except OSError:
        print(f'포트 {PORT} 사용 중입니다. 실행 중인 TV Cutter를 확인하세요.',flush=True)
        raise SystemExit(1)
    print(f'TV Cutter: http://127.0.0.1:{PORT}',flush=True)
    if '--open' in sys.argv: webbrowser.open(f'http://127.0.0.1:{PORT}')
    engine.recover_pending()
    queue_manager().start_worker()
    try: server.serve_forever()
    except KeyboardInterrupt: pass
    finally: server.server_close()

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8766);parser.add_argument('--open',action='store_true')
    options=parser.parse_args();PORT=options.port;main()
