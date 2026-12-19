"""Real TS integration check; isolated test profiles/jobs/exports stay under data/qa."""
from pathlib import Path
import json
import time
import uuid
import engine

def main(mode='background'):
    limits=engine.resource_policy.configure_background()
    if mode=='fast':limits=engine.resource_policy.set_mode('fast')
    source=Path(r'W:\TV\2026\Edited\KBS1_20261013_0600 나나 0003.ts')
    before=(source.stat().st_size,source.stat().st_mtime_ns)
    test_root=engine.DATA/'qa'/uuid.uuid4().hex
    assert engine.BASE in test_root.resolve().parents
    engine.DATA=test_root
    for name in ('profiles','jobs','cache'):
        (test_root/name).mkdir(parents=True,exist_ok=True)
    model=engine.models()
    image=engine.frame(source,3)
    faces=model.faces(image)
    # Position-based fixture selection: the face on the left, not the inset or backdrop.
    index=next(i for i,f in enumerate(faces) if 60<f[0]<160 and f[2]>25)
    reference=engine.enroll('검증용',str(source),3,index,2,8)
    job={'id':uuid.uuid4().hex,'status':'running','cancel':False}
    started=time.time()
    engine.analyze(job,{'path':str(source),'profile':reference['id'],'start':2,'end':10,'duration':180,
                        'padding_before_frames':3,'padding_after_frames':15})
    assert job['range']==[2,10],job['range']
    assert all(2<=s['start']<s['end']<=10 for s in job['segments']),job['segments']
    assert job['segments'], 'Known-positive clip was not detected'
    assert job['face_intervals'] and job['voice_intervals'], 'Both modalities must produce matches'
    preview=engine.preview(source,2,4)
    assert preview.stat().st_size>1024
    output_job={'id':uuid.uuid4().hex,'status':'running','cancel':False}
    engine.export_segments(output_job,{'path':str(source),'person':'검증용','segments':[{'start':2,'end':5}],
                                      'output':str(test_root/'exports'),'mode':'accurate'})
    result=Path(output_job['files'][0]['path'])
    metadata=engine.metadata(result)
    assert 2.9<=metadata['duration']<=3.2, metadata
    engine.command(['-i',result,'-f','null','-'])
    assert before==(source.stat().st_size,source.stat().st_mtime_ns), 'Source changed'
    report={'elapsed':round(time.time()-started,2),'resource_limits':limits,'segments':job['segments'],
            'face_intervals':job['face_intervals'],'voice_intervals':job['voice_intervals'],
            'output':str(result),'output_info':metadata,'source_unchanged':True}
    (test_root/'verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False,indent=2),flush=True)

if __name__=='__main__': main()
