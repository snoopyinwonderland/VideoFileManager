"""Disposable browser fixture: retain edited ranges when a joined buffer is gone."""
from pathlib import Path
import os
import sys
import time

ROOT=Path(__file__).resolve().parent.parent
QA=ROOT/'studio'/'data'/'qa'/'missing-buffers-ui'
os.environ['TV_CUTTER_DATA']=str(QA)
sys.path.insert(0,str(ROOT))
import engine as E
import joined_source as J
import durable_storage

QA.mkdir(parents=True,exist_ok=True)
parts=[]
for index,name in enumerate(('buffer-1.ts','buffer-2.ts','buffer-10.ts')):
    path=QA/f'buffer-{index+1}.ts'
    path.write_bytes((ROOT/'studio'/'data'/'qa'/'editing-update-ui'/'buffers'/name).read_bytes())
    parts.append(path)
result=J.create([str(p) for p in parts]);ident='a'*32
rows=[{'start':.3,'end':1.7,'selected':True,'reason':'직접 수정'},
      {'start':3.2,'end':4.7,'selected':True,'reason':'직접 수정'},
      {'start':5.2,'end':8.5,'selected':True,'reason':'직접 수정'}]
job={'id':ident,'kind':'analysis','status':'complete','progress':100,'created':time.time(),
     'completed':time.time(),'message':'buffer 누락·새로고침 복원 확인','person':'유진',
     'payload':{'path':result['path'],'person':'유진','start':0,'end':result['info']['duration']},
     'info':result['info'],'range':[0,result['info']['duration']],'segments':rows,'resumable':False}
durable_storage.write_json(QA/'jobs'/f'{ident}.json',job)
durable_storage.write_json(QA/'jobs'/f'{ident}.draft.json',{'segments':rows,'updated':time.time(),'filename_prefix':'남은 buffer 확인'})
durable_storage.write_json(QA/'ui_settings.json',{'output':str(QA/'exports')})
parts[1].unlink()
print(QA)
