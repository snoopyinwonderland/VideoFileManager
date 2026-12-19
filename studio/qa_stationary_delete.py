"""Small, disposable fixture for stationary deletion and persistent padding UI QA."""
from pathlib import Path
import os
import sys
import time

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT))
QA=ROOT/'studio'/'data'/'qa'/'stationary-delete-ui'
os.environ['TV_CUTTER_DATA']=str(QA)
import engine
import durable_storage

source=ROOT/'studio'/'data'/'qa'/'wide-timeline-ui'/'연합뉴스TV_20240110_2130.ts'
info=engine.metadata(source)
ident='f'*32
job={'id':ident,'kind':'analysis','status':'complete','progress':100,'created':time.time(),
     'completed':time.time(),'message':'Delete 위치 유지 확인','person':'유진',
     'payload':{'path':str(source),'person':'유진','start':0,'end':info['duration'],
                'padding_before_frames':3,'padding_after_frames':3},
     'info':info,'range':[0,info['duration']],
     'segments':[{'start':70,'end':90,'selected':True},{'start':110,'end':130,'selected':True}],
     'voice_intervals':[[70,90],[110,130]],'resumable':False}
durable_storage.write_json(QA/'jobs'/f'{ident}.json',job)
durable_storage.write_json(QA/'ui_settings.json',{'output':str(QA/'exports')})
print(QA)
