"""Disposable UI fixture and real output verification for the editing update."""
from pathlib import Path
import json
import os
import subprocess
import sys
import time
import uuid

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT))
QA=ROOT/'studio'/'data'/'qa'/'editing-update-ui'
os.environ['TV_CUTTER_DATA']=str(QA)
import engine as E
import durable_storage

source=ROOT/'studio'/'data'/'qa'/'wide-timeline-ui'/'연합뉴스TV_20240110_2130.ts'
if not source.exists():raise SystemExit('Run qa_wide_timeline.py first')
info=E.metadata(source);ident='d'*32
rows=[{'start':10,'end':20,'selected':True,'reason':'직접 지정'},
      {'start':40,'end':50,'selected':True,'reason':'직접 지정'}]
job={'id':ident,'kind':'analysis','status':'complete','progress':100,'created':time.time(),
     'completed':time.time(),'message':'편집 변경 시험 자료','person':'유진',
     'payload':{'path':str(source),'person':'유진','start':0,'end':info['duration']},
     'info':info,'range':[0,info['duration']],'segments':rows,
     'voice_intervals':[[10,20],[40,50]],'resumable':False}
durable_storage.write_json(QA/'jobs'/f'{ident}.json',job)
output=QA/'exports';output.mkdir(parents=True,exist_ok=True)
existing=output/f'{source.stem} 0001.ts'
if not existing.exists():existing.write_bytes(b'existing file must stay untouched')
durable_storage.write_json(QA/'ui_settings.json',{'output':str(output)})
probe=Path(r'K:\Screenshot Automation\.runtime\ffmpeg\ffmpeg-8.1.2-essentials_build\bin\ffprobe.exe')
if not probe.exists():raise SystemExit('ffprobe unavailable')
export={'id':uuid.uuid4().hex,'kind':'export','status':'running','created':time.time(),'payload':{}}
E.export_segments(export,{'path':str(source),'output':str(QA/'keyframe-check'),
    'filename_prefix':'one-second-gop','mode':'accurate','segments':[{'start':0,'end':7.3}]})
E.job_update(export,status='complete',completed=time.time())
path=export['files'][0]['path']
result=subprocess.run([str(probe),'-v','error','-select_streams','v:0','-show_packets',
    '-show_entries','packet=pts_time,flags','-of','json',path],capture_output=True,text=True,check=True,
    creationflags=E.HIDDEN)
keys=[float(p['pts_time']) for p in json.loads(result.stdout)['packets'] if 'K' in p['flags']]
gap=max(b-a for a,b in zip(keys,keys[1:]))
assert len(keys)>=7 and gap<1.01,(keys,gap)
# Verify that input seeking close to EOF can still decode an image.
image=E.jpeg(path,6.8);assert image.startswith(b'\xff\xd8')
image=E.jpeg(path,7.25);assert image.startswith(b'\xff\xd8')
report={'output':path,'keyframes':len(keys),'maximum_gap_seconds':gap,'seek_near_end_decodes':True,
        'bytes':Path(path).stat().st_size}
durable_storage.write_json(QA/'verification.json',report)
print(json.dumps(report,ensure_ascii=False))
