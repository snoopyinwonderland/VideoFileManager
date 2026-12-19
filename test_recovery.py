"""Persistence invariants: recovery keeps detections, edits and completed exports."""
import io
import json
import os
from pathlib import Path
import tempfile
import subprocess
import sys
import unittest
import uuid
from unittest.mock import patch

import durable_storage
import engine
import server


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        root=engine.BASE/'data'/'qa';root.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=root)
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        (self.root/'jobs').mkdir()

    def test_atomic_backup_recovers_valid_previous_json(self):
        target=self.root/'state.json'
        durable_storage.write_json(target,{'segments':[1]},backup=True)
        durable_storage.write_json(target,{'segments':[2]},backup=True)
        target.write_text('{broken',encoding='utf-8')
        self.assertEqual(durable_storage.read_json(target),{'segments':[1]})
        target.unlink()
        self.assertEqual(durable_storage.read_json(target),{'segments':[1]})

    def run_scan(self,stop=None):
        source=self.root/'source.ts';source.write_bytes(b'fixture')
        ident=uuid.uuid4().hex
        payload={'path':str(source),'profile':'target','start':0,'end':64}
        job={'id':ident,'status':'running','cancel':False}
        model=ScanModel(job,stop)
        with patch.object(engine,'DATA',self.root),patch.object(engine,'profiles',return_value=[{'id':'target','name':'검증','face':[1,0],'voice':[1,0]}]),patch.object(engine,'metadata',return_value={'duration':64,'fps':30}),patch.object(engine,'models',return_value=model),patch.object(engine.resource_policy,'popen',side_effect=fake_decoder),patch.object(engine.resource_policy,'release'),patch.object(engine,'audio_samples',side_effect=lambda p,a,b:engine.np.zeros(round(b*16000),engine.np.float32)):
            if stop:
                with self.assertRaises(engine.Cancelled):engine.analyze(job,payload)
                checkpoint=durable_storage.read_json(engine.checkpoint_path(ident))
                if stop=='face':self.assertEqual(checkpoint['next_frame'],5)
                else:
                    self.assertTrue(checkpoint['face_done'])
                    self.assertEqual(checkpoint['audio_cursor'],0)
                    self.assertEqual(checkpoint['voice_hits'],[])
                job['cancel']=False;model.stop=None
            engine.analyze(job,payload)
        self.assertEqual(model.frames,list(range(128)))
        return {k:job[k] for k in ('segments','face_intervals','voice_intervals')}

    def test_face_checkpoint_resumes_without_skips_or_duplicate_frames(self):
        self.assertEqual(self.run_scan('face'),self.run_scan())

    def test_uncommitted_voice_block_is_replayed_without_losing_speech(self):
        self.assertEqual(self.run_scan('voice'),self.run_scan())

    def test_changed_source_is_rejected_instead_of_using_old_detections(self):
        self.run_scan()
        record=next((self.root/'jobs').glob('*.checkpoint.json'))
        job={'id':record.stem.split('.')[0]}
        source=self.root/'source.ts';source.write_bytes(b'changed source')
        with patch.object(engine,'DATA',self.root),patch.object(engine,'profiles',return_value=[{'id':'target','face':[1,0],'voice':[1,0]}]),patch.object(engine,'metadata',return_value={'duration':64,'fps':30}):
            with self.assertRaisesRegex(ValueError,'변경'):engine.analyze(job,{'path':str(source),'profile':'target','start':0,'end':64})

    def test_draft_survives_process_memory_and_validates_times(self):
        ident=uuid.uuid4().hex
        with patch.object(engine,'DATA',self.root):
            engine.save_json(self.root/'jobs'/f'{ident}.json',{'id':ident,'kind':'analysis','status':'complete','info':{'duration':20}})
            draft=server.save_draft({'id':ident,'segments':[{'start':1.25,'end':8,'selected':False}]})
            self.assertEqual(engine.get_job(ident)['draft'],draft)
            before=(self.root/'jobs'/f'{ident}.draft.json').read_bytes()
            for start,end in ((2,1),(0,21),(0,float('nan'))):
                with self.assertRaises(ValueError):server.save_draft({'id':ident,'segments':[{'start':start,'end':end}]})
            self.assertEqual((self.root/'jobs'/f'{ident}.draft.json').read_bytes(),before)

    def test_completed_export_is_kept_and_uncommitted_rename_is_adopted(self):
        ident=uuid.uuid4().hex;source=self.root/'source.ts';source.write_bytes(b'fixture')
        output=self.root/'exports';folder=output/f'20261015_120000_{ident[:6]}';folder.mkdir(parents=True)
        files=[]
        for index in (1,2):
            path=folder/f'source 검증 {index:04d}.ts';path.write_bytes(b'x'*2048);files.append(path)
        first={'path':str(files[0]),'start':1.0,'end':2.0,'bytes':2048}
        engine.save_json(folder/'manifest.json',{'source':str(source),'mode':'copy','clips':[first]})
        before=[p.stat().st_mtime_ns for p in files]
        job={'id':ident,'output':str(folder)}
        with patch.object(engine,'DATA',self.root),patch.object(engine,'metadata',return_value={'duration':20,'bytes':7}),patch.object(engine.resource_policy,'popen') as encode:
            engine.export_segments(job,{'path':str(source),'person':'검증','output':str(output),'mode':'copy','segments':[{'start':1,'end':2},{'start':3,'end':4}]})
            encode.assert_not_called()
        self.assertEqual([p.stat().st_mtime_ns for p in files],before)
        self.assertEqual(len(job['files']),2)
        self.assertEqual(durable_storage.read_json(folder/'manifest.json')['status'],'complete')

    def test_custom_filename_is_locked_during_export_resume(self):
        ident=uuid.uuid4().hex;source=self.root/'source.ts';source.write_bytes(b'fixture')
        output=self.root/'exports';folder=output/f'20261024_120000_{ident[:6]}';folder.mkdir(parents=True)
        prefix='연합뉴스TV_20240110_2130 유진'
        dest=folder/f'{prefix} 0002.ts';dest.write_bytes(b'x'*2048)
        clip={'path':str(dest),'start':1.,'end':2.,'bytes':2048}
        record=folder/'manifest.json'
        engine.save_json(record,{'source':str(source),'mode':'copy','filename_prefix':prefix,'start_number':2,'clips':[clip]})
        payload={'path':str(source),'person':'다른 인물','output':str(output),'mode':'copy','start_number':2,'filename_prefix':prefix,'segments':[{'start':1,'end':2}]}
        job={'id':ident,'output':str(folder)};before=record.read_bytes();modified=dest.stat().st_mtime_ns
        with patch.object(engine,'DATA',self.root),patch.object(engine,'metadata',return_value={'duration':20,'bytes':7}),patch.object(engine.resource_policy,'popen') as encode:
            with self.assertRaisesRegex(ValueError,'파일명'):engine.export_segments(job,{**payload,'filename_prefix':'changed'})
            self.assertEqual(record.read_bytes(),before)
            engine.export_segments(job,payload);encode.assert_not_called()
        self.assertEqual(dest.stat().st_mtime_ns,modified)
        self.assertEqual(Path(job['files'][0]['path']).name,f'{prefix} 0002.ts')

    def test_custom_start_number_survives_resume_and_rejects_changed_number(self):
        ident=uuid.uuid4().hex;source=self.root/'source.ts';source.write_bytes(b'fixture')
        output=self.root/'exports';folder=output/f'20261023_120000_{ident[:6]}';folder.mkdir(parents=True)
        files=[]
        for number in (2,3):
            path=folder/f'source 검증 {number:04d}.ts';path.write_bytes(b'x'*2048);files.append(path)
        first={'path':str(files[0]),'start':1.0,'end':2.0,'bytes':2048}
        record=folder/'manifest.json'
        engine.save_json(record,{'source':str(source),'mode':'copy','start_number':2,'clips':[first]})
        before=[p.stat().st_mtime_ns for p in files]
        job={'id':ident,'output':str(folder)}
        payload={'path':str(source),'person':'검증','output':str(output),'mode':'copy','start_number':2,
                 'segments':[{'start':1,'end':2},{'start':3,'end':4}]}
        with patch.object(engine,'DATA',self.root),patch.object(engine,'metadata',return_value={'duration':20,'bytes':7}),patch.object(engine.resource_policy,'popen') as encode:
            saved=record.read_bytes()
            with self.assertRaisesRegex(ValueError,'시작 번호'):
                engine.export_segments(job,{**payload,'start_number':3})
            self.assertEqual(record.read_bytes(),saved)
            engine.export_segments(job,payload)
            encode.assert_not_called()
        self.assertEqual([p.stat().st_mtime_ns for p in files],before)
        self.assertEqual([Path(c['path']).name for c in job['files']],[p.name for p in files])
        self.assertEqual(durable_storage.read_json(record)['start_number'],2)
        self.assertEqual(durable_storage.read_json(record)['status'],'complete')

    @unittest.skipUnless(os.name=='nt','Windows helper process cleanup')
    def test_crashed_owner_does_not_leave_a_helper_running(self):
        script="""import os,subprocess,sys,time,resource_policy
child=resource_policy.popen([sys.executable,'-c','import os,time; print(os.getpid(),flush=True); time.sleep(60)'],stdout=subprocess.PIPE)
print(child.stdout.readline().decode().strip(),flush=True)
time.sleep(.2)
os._exit(77)
"""
        owner=subprocess.run([sys.executable,'-c',script],capture_output=True,text=True,timeout=15,
                             creationflags=subprocess.CREATE_NO_WINDOW)
        self.assertEqual(owner.returncode,77,owner.stderr)
        pid=int(owner.stdout.strip())
        import ctypes
        from ctypes import wintypes
        kernel=ctypes.WinDLL('kernel32',use_last_error=True)
        kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD];kernel.OpenProcess.restype=wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes=[wintypes.HANDLE,wintypes.DWORD];kernel.WaitForSingleObject.restype=wintypes.DWORD
        kernel.TerminateProcess.argtypes=[wintypes.HANDLE,wintypes.UINT]
        kernel.CloseHandle.argtypes=[wintypes.HANDLE]
        handle=kernel.OpenProcess(0x100001,False,pid)
        if not handle:
            self.assertEqual(ctypes.get_last_error(),87)
            return
        try:
            result=kernel.WaitForSingleObject(handle,5000)
            if result==258:kernel.TerminateProcess(handle,15)
            self.assertEqual(result,0,'Helper survived the owning process crash')
        finally:kernel.CloseHandle(handle)


class ScanModel:
    def __init__(self,job,stop):self.job=job;self.stop=stop;self.frames=[];self.voices=0
    def faces(self,image):
        self.frames.append(int(image[0,0,0]))
        if self.stop=='face' and len(self.frames)==5:self.job['cancel']=True
        return [None]
    def face_vector(self,image,face):return engine.np.array([1,0],engine.np.float32)
    def speech_intervals(self,samples):return [[0,len(samples)/16000]]
    def voice_vector(self,samples):
        self.voices+=1
        if self.stop=='voice' and self.voices==7:self.job['cancel']=True
        return engine.np.array([1,0],engine.np.float32)


def fake_decoder(args,**kwargs):
    start=float(args[args.index('-ss')+1]);duration=float(args[args.index('-t')+1])
    frames=[bytes([i])*640*360*3 for i in range(round(start*2),round((start+duration)*2))]
    class Process:
        stdout=io.BytesIO(b''.join(frames))
        def wait(self,timeout=None):return 0
        def poll(self):return 0
    return Process()


if __name__=='__main__':unittest.main()
