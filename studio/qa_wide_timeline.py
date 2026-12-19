"""Long, inexpensive fixture for seek and output-name UI verification."""
from pathlib import Path
import sys
import time
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
import engine as E
import durable_storage

root=E.BASE/'studio'/'data'/'qa'/'wide-timeline-ui'
root.mkdir(parents=True,exist_ok=True)
source=root/'연합뉴스TV_20240110_2130.ts'
if not source.exists():
    E.command(['-y','-f','lavfi','-i','testsrc2=size=320x180:rate=30000/1001:duration=150',
               '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=150',
               '-c:v','mpeg2video','-q:v','10','-c:a','ac3','-f','mpegts',source],timeout=120)
info=E.metadata(source)
(root/'jobs').mkdir(exist_ok=True)
ident='b'*32
job={'id':ident,'kind':'analysis','status':'complete','progress':100,'created':time.time(),
     'completed':time.time(),'message':'타임라인·저장 이름 검증 자료','person':'유진',
     'payload':{'path':str(source),'person':'유진','start':0,'end':info['duration'],'manual':True},
     'info':info,'range':[0,info['duration']],'segments':[
         {'start':5,'end':7,'reason':'얼굴 · 목소리','selected':True},
         {'start':80,'end':82,'reason':'목소리','selected':True}],
     'voice_intervals':[[5,7],[80,82]],'foreign_intervals':[[30,40]],'resumable':False}
durable_storage.write_json(root/'jobs'/(ident+'.json'),job)
durable_storage.write_json(root/'ui_settings.json',{'output':str(root/'exports')})
print(source)
