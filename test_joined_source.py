from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import engine as E
import joined_source as J
import durable_storage
from export_media import audio_window


class JoinedSourceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        parent=E.BASE/'studio'/'data'/'qa';parent.mkdir(parents=True,exist_ok=True)
        cls.temp=tempfile.TemporaryDirectory(dir=parent);cls.root=Path(cls.temp.name)
        cls.red=cls.root/"buffer '1.ts";cls.blue=cls.root/'buffer 2.ts';cls.green=cls.root/'buffer 3.ts'
        for path,color,frequency in [(cls.red,'red',440),(cls.blue,'blue',880),(cls.green,'lime',1320)]:
            E.command(['-n','-f','lavfi','-i',f'color=c={color}:size=320x180:rate=30000/1001:duration=2',
                       '-f','lavfi','-i',f'sine=frequency={frequency}:sample_rate=48000:duration=2',
                       '-c:v','mpeg2video','-c:a','ac3','-f','mpegts',path])

    @classmethod
    def tearDownClass(cls):cls.temp.cleanup()

    def setUp(self):
        self.directory=tempfile.TemporaryDirectory(dir=self.root);self.addCleanup(self.directory.cleanup)
        self.data=Path(self.directory.name)
        (self.data/'cache').mkdir();(self.data/'jobs').mkdir()
        patcher=patch.object(E,'DATA',self.data);patcher.start();self.addCleanup(patcher.stop)

    def test_seek_preview_audio_and_export_across_file_boundary(self):
        result=J.create([str(self.red),str(self.blue)]);path=result['path'];info=E.metadata(path)
        self.assertAlmostEqual(info['duration'],4,delta=.08);self.assertEqual(len(info['parts']),2)
        self.assertLess(Path(path).stat().st_size,10000,'joining must not copy the source media')
        first=E.frame(path,1);second=E.frame(path,info['parts'][1]['start']+.4)
        self.assertGreater(float(first[:,:,2].mean()),float(first[:,:,0].mean())+150)
        self.assertGreater(float(second[:,:,0].mean()),float(second[:,:,2].mean())+150)
        seam=info['parts'][1]['start']
        samples=E.audio_samples(path,seam-.3,.6);self.assertGreater(len(samples),8000)
        preview=E.preview(path,seam-.4,.8);self.assertGreater(preview.stat().st_size,1024)
        job={'id':'e'*32,'status':'running','kind':'export','payload':{}}
        E.export_segments(job,{'path':path,'output':str(self.data/'exports'),'filename_prefix':'joined',
                              'mode':'accurate','segments':[{'start':seam-.4,'end':seam+.6}]})
        output=job['files'][0]['path'];end=E.frame(output,.75)
        self.assertGreater(float(end[:,:,0].mean()),float(end[:,:,2].mean())+150)
        self.assertEqual(J.load(path)['parts'][1]['path'],str(self.blue.resolve()))

    def test_empty_buffers_are_ignored_and_order_is_explicit(self):
        empty=self.data/'empty.ts';empty.touch()
        result=J.create([str(self.blue),str(empty),str(self.red)])
        self.assertEqual(result['ignored_empty'],[str(empty.resolve())])
        self.assertEqual(result['info']['parts'][0]['path'],str(self.blue.resolve()))
        frame=E.frame(result['path'],.5)
        self.assertGreater(float(frame[:,:,0].mean()),float(frame[:,:,2].mean())+150)
        with self.assertRaisesRegex(ValueError,'2개 이상'):J.create([str(empty),str(self.red)])

    def test_modified_or_missing_original_is_detected_even_for_cached_preview(self):
        a=self.data/'a.ts';b=self.data/'b.ts';a.write_bytes(self.red.read_bytes());b.write_bytes(self.blue.read_bytes())
        result=J.create([str(a),str(b)]);E.preview(result['path'],0,.2)
        a.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'변경'):E.preview(result['path'],0,.2)
        with self.assertRaisesRegex(ValueError,'변경'):E.metadata(result['path'])

    def test_reject_duplicate_nested_and_incompatible_sources(self):
        with self.assertRaisesRegex(ValueError,'중복'):J.create([str(self.red),str(self.red)])
        result=J.create([str(self.red),str(self.blue)])
        with self.assertRaisesRegex(ValueError,'원본'):J.create([result['path'],str(self.red)])
        infos=[E.metadata(self.red),{**E.metadata(self.blue),'width':640}]
        with patch.object(E,'metadata',side_effect=infos),self.assertRaisesRegex(ValueError,'규격'):J.create([str(self.red),str(self.blue)])
        with self.assertRaisesRegex(ValueError,'목록'):J.load(self.data/'outside.tvjoin')

    def buffers(self):
        parts=[]
        for index,original in enumerate((self.red,self.blue,self.green)):
            path=self.data/f'buffer-{index}.ts';path.write_bytes(original.read_bytes());parts.append(path)
        return parts,J.create([str(p) for p in parts])

    def export(self,source,segments,ident='f'*32):
        payload={'path':source,'output':str(self.data/'exports'),'filename_prefix':'remaining',
                 'mode':'accurate','segments':segments}
        job={'id':ident,'status':'running','kind':'export','payload':payload}
        return job,payload

    def test_missing_first_buffer_keeps_original_times_numbers_and_resume_files(self):
        parts,result=self.buffers();parts[0].unlink()
        with self.assertRaisesRegex(ValueError,'찾을 수 없습니다'):E.metadata(result['path'])
        recovered=E.metadata(result['path'],allow_unavailable=True)
        self.assertEqual(recovered['duration'],result['info']['duration'],'Recovery must not shift the original timeline')
        self.assertEqual(recovered['bytes'],result['info']['bytes'])
        job,payload=self.export(result['path'],[{'start':.2,'end':1.5},{'start':.5,'end':2.8},{'start':4.3,'end':5.2}])
        E.export_segments(job,payload)
        self.assertEqual([Path(c['path']).name for c in job['files']],['remaining 0002.ts','remaining 0003.ts'])
        self.assertEqual(job['skipped_clips'],1);self.assertEqual(job['partial_clips'],1)
        self.assertEqual(job['files'][0]['source_ranges'],[[result['info']['parts'][1]['start'],2.8]])
        frame=E.frame(job['files'][0]['path'],.2)
        self.assertGreater(float(frame[:,:,0].mean()),float(frame[:,:,2].mean())+150)
        before=[Path(c['path']).stat().st_mtime_ns for c in job['files']]
        with patch.object(E.resource_policy,'popen') as encode:E.export_segments(job,payload);encode.assert_not_called()
        self.assertEqual([Path(c['path']).stat().st_mtime_ns for c in job['files']],before)

    def test_missing_middle_buffer_joins_only_overlapping_survivors_and_maps_voice(self):
        parts,result=self.buffers();parts[1].unlink()
        job,payload=self.export(result['path'],[{'start':1.25,'end':5.5,'audio_start':3.,'audio_end':5.2}])
        E.export_segments(job,payload);clip=job['files'][0]
        red_end=result['info']['parts'][0]['end'];green_start=result['info']['parts'][2]['start']
        length=red_end-1.25+5.5-green_start
        self.assertEqual(clip['source_ranges'],[[1.25,red_end],[green_start,5.5]])
        self.assertAlmostEqual(clip['saved_duration'],length)
        self.assertAlmostEqual(E.metadata(clip['path'])['duration'],length,delta=.15)
        # Decode sequentially to check retained content independently of TS seek indexing.
        raw=E.command(['-i',clip['path'],'-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])
        colors=E.np.frombuffer(raw,dtype=E.np.uint8).reshape(-1,3)
        red=colors[round(.3*result['info']['fps'])];green=colors[round(1.3*result['info']['fps'])]
        self.assertGreater(int(red[0]),int(red[1])+150)
        self.assertGreater(int(green[1]),int(green[0])+150)
        samples=E.np.frombuffer(E.command(['-i',clip['path'],'-map','0:a:0','-ac','1','-ar','16000','-f','f32le','pipe:1']),dtype=E.np.float32)
        self.assertLess(float(E.np.abs(samples[1600:8000]).mean()),.001)
        self.assertGreater(float(E.np.abs(samples[16000:24000]).mean()),.01)
        mapped=audio_window({'ranges':clip['source_ranges'],'duration':length},3.,5.2,False)
        self.assertAlmostEqual(mapped[0],red_end-1.25);self.assertAlmostEqual(mapped[1],red_end-1.25+5.2-green_start);self.assertFalse(mapped[2])
        self.assertTrue(audio_window({'ranges':clip['source_ranges'],'duration':length},2.5,3.5,False)[2])

    def test_replaced_buffer_is_excluded_instead_of_exporting_new_recording(self):
        parts,result=self.buffers();parts[0].write_bytes(b'new recording')
        job,payload=self.export(result['path'],[{'start':.2,'end':1.5},{'start':2.2,'end':3.4}])
        E.export_segments(job,payload)
        self.assertEqual(len(job['files']),1);self.assertEqual(job['files'][0]['segment_index'],1)
        self.assertEqual(job['unavailable_sources'][0]['reason'],'changed')

    def test_buffer_deleted_during_successful_ffmpeg_is_retried_with_survivors(self):
        parts,result=self.buffers();job,payload=self.export(result['path'],[{'start':.5,'end':3.5}])
        launch=E.resource_policy.popen;calls=[]
        def drop_buffer(args,**kwargs):
            process=launch(args,**kwargs);calls.append(process)
            if len(calls)==1:
                process.wait(timeout=20);self.assertEqual(process.returncode,0);parts[0].unlink()
            return process
        with patch.object(E.resource_policy,'popen',side_effect=drop_buffer):E.export_segments(job,payload)
        self.assertEqual(len(calls),2,'Even an early success must be checked before committing the file')
        self.assertEqual(job['files'][0]['source_ranges'],[[result['info']['parts'][1]['start'],3.5]])
        self.assertFalse(list(Path(job['output']).glob('*.partial.ts')))
        self.assertFalse(list(Path(job['output']).glob('*.ffconcat')))

    def test_all_missing_is_reported_without_creating_fake_output(self):
        parts,result=self.buffers()
        for path in parts:path.unlink()
        job,payload=self.export(result['path'],[{'start':.5,'end':5.5}]);E.export_segments(job,payload)
        self.assertEqual(job['files'],[]);self.assertEqual(job['skipped_clips'],1)
        self.assertIn('0개 파일',job['message'])
        self.assertEqual(durable_storage.read_json(Path(job['output'])/'manifest.json')['status'],'complete')

    def test_copy_mode_keeps_original_codec_when_only_later_buffer_survives(self):
        parts,result=self.buffers();parts[0].unlink()
        job,payload=self.export(result['path'],[{'start':.5,'end':3.5}]);payload['mode']='copy'
        E.export_segments(job,payload);clip=job['files'][0]
        self.assertIn('mpeg2video',E.metadata(clip['path'])['video'])
        self.assertEqual(clip['source_ranges'],[[result['info']['parts'][1]['start'],3.5]])
        frame=E.frame(clip['path'],0)
        self.assertGreater(float(frame[:,:,0].mean()),float(frame[:,:,2].mean())+150)

    def test_unrelated_encoding_error_still_stops_export(self):
        from types import SimpleNamespace
        _,result=self.buffers();job,payload=self.export(result['path'],[{'start':.5,'end':1.5}])
        process=SimpleNamespace(poll=lambda:1,returncode=1)
        with patch.object(E.resource_policy,'popen',return_value=process) as launch,patch.object(E.resource_policy,'release'):
            with self.assertRaisesRegex(ValueError,'영상 저장 실패'):E.export_segments(job,payload)
            self.assertEqual(launch.call_count,1)

    def test_paused_export_resumes_after_skipped_range_without_rewriting_completed_file(self):
        parts,result=self.buffers();parts[0].unlink()
        job,payload=self.export(result['path'],[{'start':.2,'end':1.5},{'start':2.2,'end':3.4},{'start':4.3,'end':5.2}])
        original_check=E.check_cancel
        def pause_after_saved(job):
            if job.get('saved_clips',0)==1:raise E.Paused('test pause')
            original_check(job)
        with patch.object(E,'check_cancel',side_effect=pause_after_saved),self.assertRaises(E.Paused):E.export_segments(job,payload)
        record=durable_storage.read_json(Path(job['output'])/'manifest.json')
        self.assertEqual(record['status'],'interrupted');self.assertEqual(len(record['skipped']),1)
        first=Path(record['clips'][0]['path']);before=first.stat().st_mtime_ns
        E.export_segments(job,payload)
        self.assertEqual(first.stat().st_mtime_ns,before)
        self.assertEqual([c['segment_index'] for c in job['files']],[1,2])

    def test_partial_clip_rename_before_checkpoint_recovers_its_original_source_ranges(self):
        parts,result=self.buffers();parts[0].unlink()
        job,payload=self.export(result['path'],[{'start':.5,'end':3.5}])
        original_commit=E.commit_export
        def crash_after_rename(part,dest):
            original_commit(part,dest);raise RuntimeError('test crash after rename')
        with patch.object(E,'commit_export',side_effect=crash_after_rename),self.assertRaises(RuntimeError):E.export_segments(job,payload)
        with patch.object(E.resource_policy,'popen') as encode:E.export_segments(job,payload);encode.assert_not_called()
        self.assertEqual(job['files'][0]['source_ranges'],[[result['info']['parts'][1]['start'],3.5]])


if __name__=='__main__':unittest.main()
