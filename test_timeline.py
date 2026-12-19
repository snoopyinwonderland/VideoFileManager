import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch
import numpy as np
import engine
import server
import timeline_audio
import durable_storage


class TimelineTests(unittest.TestCase):
    def setUp(self):
        root=engine.BASE/'studio'/'data'/'qa'
        root.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=root)
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        (self.root/'jobs').mkdir();(self.root/'cache').mkdir()
        self.source=self.root/'sample.ts';self.source.write_bytes(b'test')
        self.info={'duration':10,'fps':30000/1001,'bytes':4,'has_audio':True}
        patcher=patch.object(engine,'DATA',self.root);patcher.start();self.addCleanup(patcher.stop)

    def test_delete_and_clear_all_persist_without_erasing_analysis(self):
        segments=[{'start':1,'end':4,'audio_start':2,'audio_end':3,'selected':False},
                  {'start':5,'end':9,'selected':True}]
        with patch.object(engine,'metadata',return_value=self.info):
            ident=server.manual_review({'path':str(self.source),'person':'나나','segments':segments})['id']
        server.save_draft({'id':ident,'segments':segments[1:]})
        self.assertEqual(len(engine.get_job(ident)['draft']['segments']),1)
        server.save_draft({'id':ident,'segments':[]})
        job=engine.get_job(ident)
        self.assertEqual(job['draft']['segments'],[])
        self.assertEqual(len(job['segments']),2)
        self.assertEqual(server.last_review(),ident,'The latest edited file must also survive a new browser session')
        self.assertEqual(durable_storage.read_json(self.root/'review_state.json')['id'],ident)

    def test_trimmed_video_clamps_audio_and_preserves_fully_muted_split(self):
        with patch.object(engine,'metadata',return_value=self.info):
            ident=server.manual_review({'path':str(self.source),'segments':[{'start':1,'end':4,'audio_start':0,'audio_end':8}]})['id']
        saved=engine.get_job(ident)['draft']['segments'][0]
        self.assertEqual([saved['audio_start'],saved['audio_end']],[1,4])
        server.save_draft({'id':ident,'segments':[{'start':1,'end':2,'audio_start':1,'audio_end':2,'audio_muted':True}]})
        self.assertTrue(engine.get_job(ident)['draft']['segments'][0]['audio_muted'])
        with self.assertRaises(ValueError):server.save_draft({'id':ident,'segments':[{'start':1,'end':2,'audio_start':float('nan'),'audio_end':2}]})

    def test_waveform_retains_silence_and_tail_in_fixed_time_bins(self):
        samples=np.concatenate([np.zeros(8000),np.full(8000,.1),np.zeros(8000)])
        values=timeline_audio.envelope(samples,3,30)
        self.assertEqual(values[:10],[0]*10);self.assertEqual(values[20:],[0]*10)
        self.assertTrue(all(.65<v<.68 for v in values[10:20]))
        self.assertEqual(timeline_audio.envelope(samples[:16000],3,30)[20:],[0]*10)

    def test_waveform_is_bounded_cached_and_skips_active_media_worker(self):
        with self.assertRaises(ValueError):timeline_audio.waveform(self.source,0,121)
        with patch.object(engine,'metadata',return_value=self.info),patch.object(engine,'command',return_value=np.zeros(80000,dtype=np.float32).tobytes()) as command:
            first=timeline_audio.waveform(self.source,0,10,20)
            self.assertEqual(len(first['values']),20)
            with engine.ACTIVE:
                self.assertEqual(timeline_audio.waveform(self.source,0,10,20),first)
                with self.assertRaisesRegex(ValueError,'작업 중'):timeline_audio.waveform(self.source,1,5,20)
            command.assert_called_once()

    def test_copy_cannot_silently_discard_full_mute(self):
        with patch.object(engine,'metadata',return_value=self.info):
            with self.assertRaisesRegex(ValueError,'정확히 자르기'):
                engine.export_segments({'id':'0'*32},{'path':str(self.source),'mode':'copy','segments':[{'start':0,'end':2,'audio_muted':True}]})

    def test_filename_draft_survives_old_clients_and_invalid_edits(self):
        with patch.object(engine,'metadata',return_value=self.info):
            ident=server.manual_review({'path':str(self.source),'segments':[{'start':1,'end':4}]})['id']
        name='연합뉴스TV_20240110_2130 유진'
        server.save_draft({'id':ident,'segments':[{'start':1,'end':4}],'filename_prefix':name})
        server.save_draft({'id':ident,'segments':[{'start':2,'end':4}]})
        self.assertEqual(engine.get_job(ident)['draft']['filename_prefix'],name)
        with self.assertRaises(ValueError):server.save_draft({'id':ident,'segments':[],'filename_prefix':'../bad'})
        self.assertEqual(engine.get_job(ident)['draft']['segments'][0]['start'],2)


if __name__=='__main__':unittest.main()
