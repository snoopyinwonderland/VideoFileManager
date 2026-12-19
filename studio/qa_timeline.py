"""Isolated UI fixture; never touches the live queue or source recordings."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
import engine as E
import time
import durable_storage

root=E.BASE/'studio'/'data'/'qa'/'timeline-ui'
root.mkdir(parents=True,exist_ok=True)
source=root/'timeline-test.ts'
if not source.exists():
    E.command(['-y','-f','lavfi','-i','testsrc2=size=640x360:rate=30000/1001:duration=12',
               '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=12',
               '-af',"volume='if(between(t,2,9),0.5,0)':eval=frame",'-c:v','mpeg2video','-q:v','5','-c:a','ac3','-f','mpegts',source])
info=E.metadata(source)
(root/'jobs').mkdir(exist_ok=True)
job={'id':'a'*32,'kind':'analysis','status':'complete','progress':100,'created':time.time(),
     'completed':time.time(),'message':'타임라인 UI 검증 자료','person':'나나',
     'payload':{'path':str(source),'person':'나나','start':0,'end':info['duration'],'manual':True},
     'info':info,'range':[0,info['duration']],'segments':[
         {'start':1,'end':5,'audio_start':2,'audio_end':4.5,'reason':'얼굴 · 목소리','selected':True},
         {'start':7,'end':10,'audio_start':7.5,'audio_end':9,'reason':'목소리','selected':True}],
     'voice_intervals':[[2,4.5],[7.5,9]],'foreign_intervals':[[5,6]],'uncertain_voice_intervals':[[6,7]],'resumable':False}
durable_storage.write_json(root/'jobs'/('a'*32+'.json'),job)
durable_storage.write_json(root/'ui_settings.json',{'output':str(root/'exports')})
print(source)
