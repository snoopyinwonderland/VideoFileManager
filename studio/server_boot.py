"""An isolated Cutter instance for the integrated desktop application."""
from pathlib import Path
import os
import sys
import math
import time

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
import durable_storage
os.environ['TV_CUTTER_DATA']=os.environ.get('TV_STUDIO_DATA',str(HERE/'data'))
import server
import engine as E
import news_analysis
import news_models

original_analyze=E.analyze
original_create=E.create_job
def analyze(job,payload):
    return news_analysis.analyze(job,payload) if payload.get('studio_news') else original_analyze(job,payload)
def create(kind,payload,work,ident=None):
    if kind=='analysis':payload={**payload,'studio_news':True}
    result=original_create(kind,payload,work,ident=ident)
    if kind=='export' and payload.get('review_confirmed') and payload.get('analysis_id'):
        try:
            source=E.get_job(payload['analysis_id'])
            if source['kind']=='analysis' and source['status']=='complete' and source['payload']['path']==payload['path']:
                durable_storage.write_json(E.DATA/'training'/'confirmed'/f'{result}.json',{
                    'analysis_id':source['id'],'export_id':result,'source':payload['path'],'person':payload.get('person'),
                    'program':news_models.program_key(payload['path']),'suggested':source['segments'],
                    'confirmed':payload['segments'],'confirmed_at':time.time(),'used_for_training':False})
        except (OSError,ValueError,KeyError):
            # A training record must never prevent a reviewed video from being exported.
            pass
    return result
E.analyze=analyze
E.create_job=create
original_save_draft=server.save_draft
def save_draft(body):
    return original_save_draft(body)
server.save_draft=save_draft

original_file=server.Handler.file
original_get=server.Handler.do_GET
original_post=server.Handler.do_POST
original_json=server.Handler.json
def json_response(self,value,status=200):
    if self.path=='/api/health' and isinstance(value,dict):value={**value,'studio':True}
    original_json(self,value,status)
def file(self,path,media=False):
    if Path(path)==server.BASE/'web'/'index.html':
        raw=Path(path).read_text(encoding='utf-8').replace('</head>','<link rel="stylesheet" href="/studio-style.css"></head>').replace('</body>','<script src="/studio-bridge.js"></script></body>').encode('utf-8')
        self.headers_for(200,'text/html; charset=utf-8',len(raw));self.end_headers();self.wfile.write(raw)
    else:original_file(self,path,media)
def get(self):
    if self.path in ('/studio-bridge.js','/studio-style.css'):
        self.guard();original_file(self,HERE/('cutter_bridge.js' if self.path.endswith('.js') else 'studio.css'))
    else:original_get(self)
def post(self):
    if self.path!='/api/studio/intro':return original_post(self)
    try:
        self.guard(True)
        size=int(self.headers.get('Content-Length',0))
        if not 0<size<10000:raise ValueError('요청 크기를 확인하세요.')
        import json
        body=json.loads(self.rfile.read(size))
        path=str(server.allowed_path(body['path']))
        if not E.ACTIVE.acquire(blocking=False):raise ValueError('진행 중인 작업이 끝난 뒤 등록하세요.')
        try:
            with E.AI_LOCK:value=news_models.learn_intro(path,str(body['profile']))
        finally:E.ACTIVE.release()
        self.json(value)
    except PermissionError as exc:self.json({'error':str(exc)},403)
    except Exception as exc:self.json({'error':str(exc)},400)
server.Handler.file=file
server.Handler.do_GET=get
server.Handler.do_POST=post
server.Handler.json=json_response
server.PORT=int(os.environ.get('TV_STUDIO_PORT','8767'))
server.main()
