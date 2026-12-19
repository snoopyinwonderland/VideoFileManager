"""Boundary rules and safe path selection tests."""
import unittest
import tempfile
import json
from unittest.mock import patch, Mock
from pathlib import Path
import engine
import server

class ExportNumberTests(unittest.TestCase):
    def test_custom_filename_and_legacy_default(self):
        self.assertEqual(engine.export_filename_prefix({'filename_prefix':'연합뉴스TV_20240110_2130 유진'}),'연합뉴스TV_20240110_2130 유진')
        self.assertEqual(engine.export_filename_prefix({'path':'K:/source.ts','person':'나나'}),'source 나나')
        for value in ('','   ','../escape','a/b','a\\b','bad:name','bad?name','bad.','x'*161,None):
            with self.subTest(value=value),self.assertRaises(ValueError):engine.export_filename_prefix({'filename_prefix':value})

    def test_audio_bounds_outside_video_and_copy_with_muted_margin_are_rejected(self):
        with patch.object(engine,'metadata',return_value={'duration':20,'bytes':7,'has_audio':True}):
            for bounds in ((0,2),(1.5,3.1),(2,1.5),(float('nan'),2)):
                with self.subTest(bounds=bounds),self.assertRaisesRegex(ValueError,'음성 범위'):
                    engine.export_segments({'id':'0'*32},{'path':'unused.ts','segments':[{'start':1,'end':3,'audio_start':bounds[0],'audio_end':bounds[1]}]})
            with self.assertRaisesRegex(ValueError,'정확히 자르기'):
                engine.export_segments({'id':'0'*32},{'path':'unused.ts','mode':'copy','segments':[{'start':1,'end':3,'audio_start':1.5,'audio_end':2.5}]})

    def test_start_number_defaults_to_one_and_accepts_whole_numbers(self):
        self.assertEqual(engine.export_start_number({}),1)
        for value in (2,2.0,'0002'):
            self.assertEqual(engine.export_start_number({'start_number':value}),2)
        self.assertEqual(engine.export_start_number({'start_number':9998,'segments':[{},{}]}),9998)

    def test_invalid_numbers_and_number_overflow_are_rejected(self):
        for value in (0,-1,1.5,10000,True,None,'',float('nan'),float('inf')):
            with self.subTest(value=value),self.assertRaises(ValueError):
                engine.export_start_number({'start_number':value})
        with self.assertRaisesRegex(ValueError,'9999'):
            engine.export_start_number({'start_number':9999,'segments':[{},{}]})


class BoundaryTests(unittest.TestCase):
    def test_overlapping_face_and_voice_are_one_clip(self):
        self.assertEqual(engine.merge_intervals([(3,4),(1,3.1),(8,9)]),[[1,4],[8,9]])

    def test_presenter_clip_keeps_voice_after_face_and_excludes_isolated_voice(self):
        self.assertEqual(engine.candidate_intervals([[2,5]],[[4,8],[10,12]]),[[2,8]])
        self.assertEqual(engine.candidate_intervals([[2,5]],[[1.8,8]]),[[2,8]])
        self.assertEqual(engine.candidate_intervals([],[[10,12]]),[])

    def test_face_or_voice_mode_keeps_offscreen_only_speech(self):
        self.assertEqual(engine.candidate_intervals([[2,5]],[[4,8],[10,12]],'face_or_voice'),[[2,8],[10,12]])

    def test_padding_stops_at_foreign_voice(self):
        self.assertEqual(engine.padded_intervals([[2,4]],[[1,1.95],[4.04,5]],.1,.5,0,10),[[1.95,4.04]])

    def test_visible_target_is_kept_during_other_presenters_speech(self):
        # A shared anchor shot stays intact; foreign speech only limits outer padding.
        self.assertEqual(engine.padded_intervals([[2,8]],[[1,2],[3,6],[8,9]],.1,.5,0,10),[[2,8]])

    def test_padding_clamped_to_media(self):
        self.assertEqual(engine.padded_intervals([[0,2],[8,10]],[],.1,.5,0,10),[[0,2.5],[7.9,10]])

    def test_start_and_end_padding_are_independent(self):
        self.assertEqual(engine.padded_intervals([[2,4]],[],.1,.5,0,10),[[1.9,4.5]])
        self.assertEqual(engine.padded_intervals([[2,4]],[],0,.5,0,10),[[2,4.5]])
        self.assertEqual(engine.padded_intervals([[2,4]],[],.1,0,0,10),[[1.9,4]])

    def test_padding_preferences_support_old_jobs_and_validate_whole_frames(self):
        self.assertEqual(engine.padding_frames({}),(3,15))
        self.assertEqual(engine.padding_frames({'padding_frames':3.0}),(3,3))
        self.assertEqual(engine.padding_frames({'padding_frames':3,'padding_after_frames':30}),(3,30))
        self.assertEqual(engine.padding_frames({'padding_before_frames':0,'padding_after_frames':120}),(0,120))
        for bad in (-1,121,1.5,float('nan'),float('inf')):
            with self.subTest(value=bad),self.assertRaises(ValueError):
                engine.padding_frames({'padding_after_frames':bad})

    def test_job_path_traversal_rejected(self):
        with self.assertRaises(ValueError): engine.get_job('../../server')

    def test_nonfinite_times_rejected(self):
        with self.assertRaises(ValueError): server.number({'start':float('nan')},'start')
        with self.assertRaises(ValueError): server.number({'start':-1},'start')

class ThresholdTests(unittest.TestCase):
    def setUp(self):
        self.root=(engine.BASE/'data'/'qa').resolve()
        self.assertIn(engine.BASE.resolve(),self.root.parents)
        self.root.mkdir(parents=True,exist_ok=True)

    def test_person_settings_saved_to_disk_and_preserved_on_update(self):
        with tempfile.TemporaryDirectory(dir=self.root) as folder, patch.object(server,'THRESHOLDS_FILE',Path(folder)/'thresholds.json'):
            server.save_thresholds({'name':'나나','face_threshold':.45,'voice_threshold':.85})
            server.save_thresholds({'name':'주연','face_threshold':.5,'voice_threshold':.9})
            server.save_thresholds({'name':'나나','face_threshold':.46,'voice_threshold':.86})
            disk=server.saved_thresholds()
            self.assertEqual(disk,{'나나':{'face_threshold':.46,'voice_threshold':.86},'주연':{'face_threshold':.5,'voice_threshold':.9}})
            self.assertIn('나나',server.THRESHOLDS_FILE.read_text(encoding='utf-8'))

    def test_invalid_settings_leave_previous_values_intact(self):
        with tempfile.TemporaryDirectory(dir=self.root) as folder, patch.object(server,'THRESHOLDS_FILE',Path(folder)/'thresholds.json'):
            server.save_thresholds({'name':'나나','face_threshold':.42,'voice_threshold':.8})
            before=server.THRESHOLDS_FILE.read_bytes()
            for bad in (float('nan'),1.01,0):
                with self.assertRaises(ValueError):
                    server.save_thresholds({'name':'나나','face_threshold':bad,'voice_threshold':.8})
            self.assertEqual(before,server.THRESHOLDS_FILE.read_bytes())

class RangeAndHistoryTests(unittest.TestCase):
    def setUp(self):
        self.root=engine.BASE/'data'/'qa'
        self.root.mkdir(parents=True,exist_ok=True)

    def test_explicit_end_is_used_instead_of_legacy_duration(self):
        self.assertEqual(engine.analysis_range({'start':10,'end':35,'duration':180},100),(10,35))
        self.assertEqual(engine.analysis_range({'start':10,'duration':180},100),(10,100))
        self.assertEqual(engine.analysis_range({'start':10,'duration':0},100),(10,100))
        self.assertEqual(engine.analysis_range({'start':10,'duration':3},100),(10,13))

    def test_invalid_or_out_of_media_range_is_rejected(self):
        for payload in ({'start':10,'end':9},{'start':10,'end':11},{'start':-1,'end':20},
                        {'start':0,'end':101},{'start':0,'end':float('nan')},
                        {'start':float('inf'),'end':100},{'duration':-1}):
            with self.subTest(payload=payload),self.assertRaises(ValueError):
                engine.analysis_range(payload,100)

    def test_recency_uses_all_completed_jobs_and_remembers_export_parent(self):
        with tempfile.TemporaryDirectory(dir=self.root) as folder,patch.object(engine,'DATA',Path(folder)):
            jobs=Path(folder)/'jobs';jobs.mkdir()
            records=[{'kind':'analysis','status':'complete','person':'예전 인물','created':1},
                     {'kind':'export','status':'complete','payload':{'person':'재은','output':'W:\\TV'},'created':2,'completed':30},
                     {'kind':'analysis','status':'complete','person':'나나','created':3,'completed':20},
                     {'kind':'analysis','status':'cancelled','person':'중지 인물','created':100},
                     {'kind':'export','status':'error','payload':{'person':'실패 인물','output':'Q:\\잘못된폴더'},'created':101}]
            records += [{'kind':'analysis','status':'complete','person':'나나','created':i} for i in range(4,18)]
            for i,record in enumerate(records):
                (jobs/f'{i}.json').write_text(json.dumps(record),encoding='utf-8')
            (jobs/'broken.json').write_text('{',encoding='utf-8')
            result=engine.editing_history()
            self.assertEqual(result,{'recent_people':{'예전 인물':1,'재은':30,'나나':20},'last_output':'W:\\TV'})

    def test_output_folder_saved_on_disk_and_invalid_input_keeps_saved_value(self):
        with tempfile.TemporaryDirectory(dir=self.root) as folder,patch.object(server,'UI_SETTINGS_FILE',Path(folder)/'ui_settings.json'):
            output=str(Path(folder).resolve())
            server.save_ui_settings({'output':output})
            self.assertEqual(server.ui_settings(),{'output':output})
            with self.assertRaises(ValueError):server.save_ui_settings({'output':'relative/folder'})
            self.assertEqual(server.ui_settings(),{'output':output})

    def test_padding_settings_remember_updates_without_changing_output_or_other_edge(self):
        with tempfile.TemporaryDirectory(dir=self.root) as folder,patch.object(server,'UI_SETTINGS_FILE',Path(folder)/'ui_settings.json'):
            output=str(Path(folder).resolve())
            server.save_ui_settings({'output':output})
            server.save_ui_settings({'padding_before_frames':7,'padding_after_frames':21})
            server.save_ui_settings({'padding_before_frames':0})
            server.save_ui_settings({'output':output})
            expected={'output':output,'padding_before_frames':0,'padding_after_frames':21}
            self.assertEqual(server.ui_settings(),expected)
            self.assertEqual(json.loads(server.UI_SETTINGS_FILE.read_text(encoding='utf-8')),expected)
            for bad in (-1,121,1.5,float('nan'),'invalid'):
                with self.subTest(value=bad),self.assertRaises(ValueError):
                    server.save_ui_settings({'padding_before_frames':4,'padding_after_frames':bad})
                self.assertEqual(server.ui_settings(),expected,'An invalid edge must not partially overwrite saved preferences')

class FolderTests(unittest.TestCase):
    def setUp(self):
        self.root=(engine.BASE/'data'/'qa').resolve()
        self.assertIn(engine.BASE.resolve(),self.root.parents)
        self.root.mkdir(parents=True,exist_ok=True)

    def test_any_absolute_video_path_is_accepted(self):
        for value in ('S:/recordings/example.ts','C:/news/example.mp4','D:/TV/2024/Edited/example.ts'):
            self.assertEqual(server.allowed_path(value,exists=False),Path(value).resolve())
        self.assertEqual(server.allowed_path('S:',exists=False,directory=True),Path('S:/').resolve())
        for value in ('relative.ts','C:/Windows/system.ini'):
            with self.assertRaises(ValueError): server.allowed_path(value,exists=False)

    def test_directory_browser_lists_folders_and_supported_videos(self):
        with tempfile.TemporaryDirectory(dir=self.root) as folder:
            path=Path(folder)
            (path/'Z folder').mkdir()
            (path/'A recording.ts').write_bytes(b'123')
            (path/'notes.txt').write_text('not a video',encoding='utf-8')
            result=server.browse_directory(str(path))
            self.assertEqual([e['name'] for e in result['entries']],['Z folder','A recording.ts'])
            self.assertEqual(result['entries'][1]['bytes'],3)
            self.assertEqual(result['parent'],str(path.parent))
            self.assertEqual([e['name'] for e in server.browse_directory(str(path),'RECORDING')['entries']],['A recording.ts'])

    def test_computer_lists_drives_and_drive_root_returns_to_computer(self):
        with patch.object(server,'drive_roots',return_value=[Path('C:/'),Path('S:/')]):
            result=server.browse_directory('')
            self.assertTrue(result['computer'])
            self.assertIsNone(result['parent'])
            self.assertEqual([e['path'] for e in result['entries']],[str(Path('C:/')),str(Path('S:/'))])
        with patch.object(server,'allowed_path',return_value=Path('S:/')),patch.object(server.os,'scandir') as entries:
            entries.return_value.__enter__.return_value=[]
            self.assertEqual(server.browse_directory('S:/')['parent'],'')

    def test_native_picker_cancel_releases_process_and_lock(self):
        process=Mock(returncode=0)
        process.communicate.return_value=(b'{"cancelled":true}',b'')
        with patch.object(server.subprocess,'Popen',return_value=process):
            self.assertEqual(server.pick_folder(str(self.root)),{'cancelled':True})
        self.assertIsNone(server.PICKER_PROCESS)
        self.assertFalse(server.PICKER_LOCK.locked())

    def test_native_picker_failure_releases_lock_for_retry(self):
        process=Mock(returncode=1)
        process.communicate.return_value=(b'',b'failure')
        with patch.object(server.subprocess,'Popen',return_value=process):
            with self.assertRaises(ValueError): server.pick_folder(str(self.root))
        self.assertIsNone(server.PICKER_PROCESS)
        self.assertFalse(server.PICKER_LOCK.locked())

if __name__=='__main__': unittest.main()
