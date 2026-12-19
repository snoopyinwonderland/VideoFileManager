from pathlib import Path
import hashlib
import json
import os
import shutil
import sys
import time
import uuid

HERE=Path(__file__).resolve().parent
os.environ['TV_CUTTER_DATA']=str(HERE/'data')
sys.path.insert(0,str(HERE.parent))
import engine as E
import news_analysis
import durable_storage

E.resource_policy.configure_background()
qa=HERE/'data'/'qa'/uuid.uuid4().hex
qa.mkdir(parents=True)
for name in ('jobs','cache'):(qa/name).mkdir()
shutil.copytree(HERE/'data'/'profiles',qa/'profiles')
shutil.copytree(HERE/'data'/'intro_templates',qa/'intro_templates')
E.DATA=qa
catalog=json.loads((HERE.parent/'video_classification.json').read_text(encoding='utf-8'))
candidates=sorted([r for r in catalog if r['channel']=='KBS1' and r['label']=='나나' and '_0600' in r['name']
                   and r['name'].endswith('0001.ts') and r['date']<'20261013' and r['bytes']>1000000],key=lambda r:r['date'],reverse=True)
heldout=next((r['path'] for r in candidates[:20] if Path(r['path']).exists()),None)
sources=[r'W:\TV\2026\Edited\KBS1_20261013_0600 나나 0001.ts']
if heldout:sources.append(heldout)
sources.append(r'W:\TV\2026\Edited\KBS1_20261013_0600 나나 0003.ts')
reports=[]
for source in sources:
    ident=uuid.uuid4().hex
    job={'id':ident,'kind':'analysis','status':'running','cancel':False,'created':time.time()}
    started=time.monotonic()
    news_analysis.analyze(job,{'path':source,'profile':'afee074e1a4c370d98b6','start':0,'duration':0,
        'face_threshold':.42,'voice_threshold':.8,'padding_before_frames':3,'padding_after_frames':15})
    reports.append({'source':source,'duration':job['info']['duration'],'elapsed':round(time.monotonic()-started,2),
                    'segments':job['segments'],'faces':job['face_intervals'],'voices':job['voice_intervals'],
                    'foreign':job.get('foreign_intervals'),'intros':job.get('intro_intervals')})
    print(json.dumps(reports[-1],ensure_ascii=False),flush=True)

source=sources[-1]
job={'id':uuid.uuid4().hex,'kind':'export','status':'running','cancel':False}
E.export_segments(job,{'path':source,'output':str(qa/'exports'),'person':'음성여유검증','start_number':2,
                       'segments':[{'start':1,'end':3,'audio_start':1.5,'audio_end':2.5}],'mode':'accurate'})
file=job['files'][0]['path']
audio=E.np.frombuffer(E.command(['-i',file,'-vn','-ac','1','-ar','16000','-f','f32le','pipe:1']),E.np.float32)
levels=[float(E.np.sqrt(E.np.mean(audio[int(a*16000):int(b*16000)]**2))) for a,b in ((.08,.3),(.7,1.3),(1.75,1.95))]
assert levels[0]<.001 and levels[2]<.001 and levels[1]>.001,levels
result={'analyses':reports,'audio_margin_test':{'output':file,'rms_levels':levels,'passed':True},'qa':str(qa)}
(HERE/'research'/'news-validation.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps({'audio_margin_rms':levels,'qa':str(qa)},ensure_ascii=False))
