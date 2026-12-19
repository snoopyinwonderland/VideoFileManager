"""Queue invariants: ordered, durable, isolated results; never implicit exports."""
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

import engine as E
import server
from analysis_queue import AnalysisQueue


class QueueTests(unittest.TestCase):
    def setUp(self):
        root=E.BASE/'data'/'qa';root.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=root)
        self.root=Path(self.temp.name);(self.root/'jobs').mkdir()
        self.patches=[patch.object(E,'DATA',self.root),patch.object(E,'JOBS',{}),
                      patch.object(E,'profiles',return_value=[{'id':'target','name':'검증'}])]
        for p in self.patches:p.start()
        self.queue=AnalysisQueue(self.root/'analysis_queue.json')

    def tearDown(self):
        self.assertFalse(E.ACTIVE.locked())
        for p in reversed(self.patches):p.stop()
        self.temp.cleanup()

    def record(self,name='first.ts',profile='target'):
        return {'path':str(self.root/name),'profile':profile,'person':'검증',
                'options':{'start':0,'end':4,'padding_before_frames':3,'padding_after_frames':15},
                'thresholds':{'검증':{'face_threshold':.5,'voice_threshold':.85}},'range_mode':'current'}

    def finish(self,job,payload):
        E.job_update(job,person='검증',info={'duration':4,'bytes':4},segments=[{'start':1,'end':3}])

    def request_all(self):
        for item in self.queue.data['items']:
            if item['status'] in ('waiting','paused'):
                self.queue.update(item['id'],'scan')

    def wait_job(self,ident,status='complete'):
        deadline=time.monotonic()+3
        while time.monotonic()<deadline:
            job=E.get_job(ident)
            if job['status']==status and not E.ACTIVE.locked():return job
            time.sleep(.01)
        self.fail(f'Job did not reach {status}: {E.get_job(ident)}')

    def test_queue_runs_one_at_a_time_in_list_order(self):
        calls=[];release=threading.Event();entered=threading.Event()
        def work(job,payload):
            calls.append(Path(payload['path']).name);entered.set()
            release.wait(2);self.finish(job,payload)
        self.queue.add([self.record(),self.record('second.ts')]);self.request_all()
        with patch.object(E,'analyze',side_effect=work):
            try:
                self.queue.tick();self.assertTrue(entered.wait(1));self.queue.tick()
                self.assertEqual(calls,['first.ts'])
                first=self.queue.snapshot()['items'][0]['job_id'];release.set();self.wait_job(first)
                self.queue.tick();second=self.queue.snapshot()['items'][1]['job_id'];self.wait_job(second)
                self.queue.tick()
            finally:release.set()
        self.assertEqual(calls,['first.ts','second.ts'])
        result=self.queue.snapshot()
        self.assertEqual([x['count'] for x in result['items']],[1,1])
        self.assertFalse(result['running'])
        self.assertFalse((self.root/'exports').exists())

    def test_duplicate_pending_source_is_skipped_and_settings_are_frozen(self):
        record=self.record()
        result=self.queue.add([record,record])
        self.assertEqual((result['added'],result['skipped']),(1,1))
        record['options']['end']=999
        self.assertEqual(self.queue.snapshot()['items'][0]['options']['end'],4)

    def test_completed_job_is_adopted_after_restart_without_duplicate(self):
        self.queue.add([self.record()]);self.request_all()
        with patch.object(E,'analyze',side_effect=self.finish) as work:
            self.queue.tick();ident=self.queue.data['items'][0]['job_id'];self.wait_job(ident)
            recovered=AnalysisQueue(self.queue.path);recovered.tick()
            self.assertEqual(recovered.snapshot()['items'][0]['status'],'complete')
            self.assertEqual(work.call_count,1)
        self.assertEqual(len(list((self.root/'jobs').glob('[a-f0-9]'*32+'.json'))),1)

    def test_crash_before_job_creation_reuses_committed_id(self):
        self.queue.add([self.record()]);self.request_all()
        ident=uuid.uuid4().hex;self.queue.data['items'][0].update(status='launching',job_id=ident);self.queue.save()
        recovered=AnalysisQueue(self.queue.path)
        with patch.object(E,'analyze',side_effect=self.finish):
            recovered.tick();self.wait_job(ident)
        self.assertEqual(recovered.snapshot()['items'][0]['job_id'],ident)

    def test_pause_after_current_preserves_remaining_items(self):
        self.queue.add([self.record(),self.record('second.ts')]);self.request_all()
        with patch.object(E,'analyze',side_effect=self.finish) as work:
            self.queue.tick();self.queue.control('pause')
            self.wait_job(self.queue.data['items'][0]['job_id']);self.queue.tick()
            recovered=AnalysisQueue(self.queue.path);recovered.tick()
            self.assertEqual(work.call_count,1)
            self.assertEqual(recovered.snapshot()['items'][1]['status'],'waiting')

    def test_stop_and_explicit_restart_resumes_same_job(self):
        calls=[];entered=threading.Event()
        def work(job,payload):
            calls.append(job['id']);entered.set()
            if len(calls)==1:
                while not job.get('pause'):time.sleep(.01)
                E.check_cancel(job)
            self.finish(job,payload)
        self.queue.add([self.record()]);self.request_all()
        with patch.object(E,'analyze',side_effect=work):
            self.queue.tick();self.assertTrue(entered.wait(1))
            ident=self.queue.data['items'][0]['job_id'];self.queue.control('stop');self.wait_job(ident,'paused')
            recovered=AnalysisQueue(self.queue.path);recovered.tick()
            self.assertFalse(recovered.snapshot()['running'])
            recovered.control('start');recovered.tick();self.wait_job(ident)
        self.assertEqual(calls,[ident,ident])

    def test_ambiguous_auto_person_does_not_block_next_video(self):
        self.queue.add([self.record(profile='auto'),self.record('second.ts')]);self.request_all()
        with patch('person_guess.guess',return_value={'selected':None,'candidates':[{'id':'target','name':'검증'}]}),patch.object(E,'analyze',side_effect=self.finish):
            self.queue.tick();self.queue.tick()
            self.wait_job(self.queue.data['items'][1]['job_id']);self.queue.tick()
        result=self.queue.snapshot()['items']
        self.assertEqual([x['status'] for x in result],['needs_person','complete'])
        self.assertNotIn('job_id',result[0])

    def test_failed_scan_does_not_block_next_or_delete_old_results(self):
        self.queue.add([self.record(),self.record('second.ts')]);self.request_all()
        def work(job,payload):
            if payload['path'].endswith('first.ts'):raise ValueError('broken media')
            self.finish(job,payload)
        with patch.object(E,'analyze',side_effect=work):
            self.queue.tick();first=self.queue.data['items'][0]['job_id'];self.wait_job(first,'error')
            self.queue.tick();second=self.queue.data['items'][1]['job_id'];self.wait_job(second);self.queue.tick()
        self.assertEqual([x['status'] for x in self.queue.snapshot()['items']],['error','complete'])
        self.queue.update(self.queue.data['items'][1]['id'],'remove')
        self.assertEqual(E.get_job(second)['segments'],[{'start':1,'end':3}])

    def test_manual_person_choice_after_uncertain_guess_runs_with_chosen_profile(self):
        self.queue.add([self.record(profile='auto')]);self.request_all()
        with patch('person_guess.guess',return_value={'selected':None,'candidates':[{'id':'target','name':'검증'}]}):
            self.queue.tick();self.queue.tick()
        self.assertFalse(self.queue.snapshot()['running'])
        item=self.queue.data['items'][0]
        self.queue.update(item['id'],'person','target','검증')
        self.request_all()
        with patch.object(E,'analyze',side_effect=self.finish):
            self.queue.tick();job=self.wait_job(item['job_id'])
        self.assertEqual(job['payload']['profile'],'target')
        self.assertEqual(job['payload']['face_threshold'],.5)
        self.assertEqual(self.queue.snapshot()['items'][0]['status'],'complete')

    def test_manual_work_has_priority_over_waiting_queue(self):
        self.queue.add([self.record()]);self.request_all()
        E.ACTIVE.acquire()
        try:
            with patch.object(E,'create_job') as create:
                self.queue.tick();create.assert_not_called()
        finally:E.ACTIVE.release()
        self.queue.control('pause')

    def test_order_and_all_entries_survive_without_recent_job_limit(self):
        self.queue.add([self.record(f'{n:02}.ts') for n in range(15)])
        last=self.queue.data['items'][-1]['id'];self.queue.update(last,'up')
        recovered=AnalysisQueue(self.queue.path)
        self.assertEqual(len(recovered.snapshot()['items']),15)
        self.assertEqual(recovered.data['items'][-2]['id'],last)

    def test_global_resume_never_requests_unselected_files(self):
        self.queue.add([self.record(),self.record('second.ts')])
        with self.assertRaisesRegex(ValueError,'탐색 버튼'):
            self.queue.control('start')
        with patch.object(E,'create_job') as create:
            self.queue.tick();create.assert_not_called()
        self.assertTrue(all(not x['requested'] and x['status']=='waiting' for x in self.queue.snapshot()['items']))

    def test_only_requested_files_run_and_idle_gaps_survive_restart(self):
        self.queue.add([self.record(),self.record('second.ts'),self.record('third.ts')])
        first,second,third=self.queue.data['items']
        self.queue.update(third['id'],'scan');self.queue.update(first['id'],'scan')
        recovered=AnalysisQueue(self.queue.path)
        with patch.object(E,'analyze',side_effect=self.finish) as work:
            recovered.tick();self.wait_job(recovered.data['items'][0]['job_id'])
            recovered.tick();self.wait_job(recovered.data['items'][2]['job_id'])
            recovered.tick()
        self.assertEqual([Path(call.args[1]['path']).name for call in work.call_args_list],['first.ts','third.ts'])
        items=recovered.snapshot()['items']
        self.assertEqual([x['status'] for x in items],['complete','waiting','complete'])
        self.assertFalse(items[1]['requested']);self.assertNotIn('job_id',items[1])
        self.assertFalse(recovered.snapshot()['running'])

    def test_added_file_stays_idle_while_another_requested_file_runs(self):
        release=threading.Event();entered=threading.Event()
        def work(job,payload):
            entered.set();release.wait(2);self.finish(job,payload)
        self.queue.add([self.record()]);self.request_all()
        with patch.object(E,'analyze',side_effect=work) as analyze:
            try:
                self.queue.tick();self.assertTrue(entered.wait(1))
                self.queue.add([self.record('second.ts')]);release.set()
                self.wait_job(self.queue.data['items'][0]['job_id']);self.queue.tick()
                self.assertEqual(analyze.call_count,1)
            finally:release.set()
        second=self.queue.snapshot()['items'][1]
        self.assertEqual(second['status'],'waiting');self.assertFalse(second['requested'])

    def test_cancel_pending_request_keeps_file_and_only_runs_other_request(self):
        self.queue.add([self.record(),self.record('second.ts')]);self.request_all()
        first,second=self.queue.data['items'];self.queue.update(first['id'],'unrequest')
        with patch.object(E,'analyze',side_effect=self.finish) as work:
            self.queue.tick();self.wait_job(second['job_id']);self.queue.tick()
        self.assertEqual(work.call_count,1)
        self.assertEqual(self.queue.snapshot()['items'][0]['status'],'waiting')
        self.assertNotIn('job_id',self.queue.data['items'][0])

    def test_old_waiting_queue_does_not_auto_start_after_update(self):
        self.queue.add([self.record(),self.record('second.ts')])
        for item in self.queue.data['items']:item.pop('requested')
        self.queue.data['running']=True;self.queue.save()
        recovered=AnalysisQueue(self.queue.path)
        with patch.object(E,'create_job') as create:
            recovered.tick();create.assert_not_called()
        self.assertFalse(recovered.snapshot()['running'])
        self.assertTrue(all(x['status']=='waiting' and not x['requested'] for x in recovered.snapshot()['items']))

    def test_changing_person_clears_scan_request(self):
        self.queue.add([self.record()]);self.request_all()
        item=self.queue.data['items'][0]
        self.queue.update(item['id'],'person','target','검증')
        with patch.object(E,'create_job') as create:
            self.queue.tick();create.assert_not_called()
        self.assertFalse(self.queue.snapshot()['items'][0]['requested'])

    def test_server_validates_all_paths_before_adding_any(self):
        first=self.root/'first.ts';first.write_bytes(b'fixture')
        with self.assertRaises(ValueError):server.queue_records({'paths':[str(first),'relative.ts'],'profile':'target'})
        with patch.object(server,'saved_thresholds',return_value={}):
            records=server.queue_records({'paths':[str(first)],'profile':'target'})
        self.assertEqual(records[0]['options']['duration'],0)
        self.assertNotIn('end',records[0]['options'])


if __name__=='__main__':unittest.main()
