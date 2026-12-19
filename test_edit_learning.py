import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import durable_storage
import edit_learning as L
import engine as E


class EditLearningTests(unittest.TestCase):
    def setUp(self):
        parent=E.BASE/'studio'/'data'/'qa';parent.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=parent);self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        patcher=patch.object(E,'DATA',self.root);patcher.start();self.addCleanup(patcher.stop)

    def job(self,day,ident):
        source=self.root/f'KBS1_202610{day:02d}_0600.ts';source.write_bytes(b'fixture')
        rows=[{'start':a,'end':a+5,'selected':True,'audio_start':a+.1,'audio_end':a+4.9} for a in [10,30,50]]
        confirmed=[{**s,'start':s['start']-2/30,'end':s['end']+4/30} for s in rows]
        job={'id':ident,'kind':'analysis','status':'complete','person':'검증',
             'payload':{'path':str(source)},'info':{'duration':100,'fps':30},
             'segments':rows,'draft':{'segments':confirmed}}
        durable_storage.write_json(self.root/'jobs'/f'{ident}.json',job)
        return job

    def test_explicit_confirmation_dedup_and_boundary_estimator(self):
        a=self.job(23,'a'*32);b=self.job(24,'b'*32)
        with self.assertRaisesRegex(ValueError,'확인'):L.handle({'id':a['id'],'command':'save'})
        for job in [a,a,b]:result=L.handle({'id':job['id'],'command':'save','review_confirmed':True})
        self.assertEqual((result['files'],result['samples']),(2,6))
        self.assertTrue(result['ready']);self.assertEqual((result['start_frames'],result['end_frames']),(-2,4))
        saved=durable_storage.read_json(self.root/'training'/'edits'/f"{a['id']}.json")
        self.assertFalse(saved['neural_network_retrained']);self.assertEqual(saved['edit_regions'],a['draft']['segments'])

    def test_split_merge_large_changes_do_not_teach_wrong_offsets(self):
        original=[{'start':10,'end':20}]
        self.assertEqual(L.matched_offsets(original,[{'start':10,'end':15},{'start':15,'end':20}],30),[])
        self.assertEqual(L.matched_offsets([{'start':10,'end':20},{'start':20,'end':30}],[{'start':10,'end':30}],30),[])
        self.assertEqual(L.matched_offsets(original,[{'start':13,'end':20}],30),[])

    def test_apply_preserves_audio_and_foreign_voice_limits_and_manual_edits(self):
        job=self.job(24,'b'*32);job['draft']['segments']=job['segments']
        job['foreign_intervals']=[[8,9.98],[15.02,18]]
        learned={'ready':True,'start_frames':-2,'end_frames':4}
        rows=L.proposal(job,learned)
        self.assertEqual((rows[0]['start'],rows[0]['end']),(9.98,15.02))
        self.assertEqual(rows[0]['audio_start'],10.1);self.assertEqual(rows[0]['audio_end'],14.9)
        job['draft']['segments']=[{**s,'start':s['start']+.1} for s in job['segments']]
        with self.assertRaisesRegex(ValueError,'수동 수정'):L.proposal(job,learned)

    def test_person_and_program_scopes_do_not_mix(self):
        job=self.job(24,'b'*32);L.handle({'id':job['id'],'command':'save','review_confirmed':True})
        other={**job,'person':'다른 인물'}
        self.assertEqual(L.summary(other)['files'],0)
        other={**job,'payload':{'path':str(self.root/'KBS1_20261024_1200.ts')}}
        self.assertEqual(L.summary(other)['files'],0)

    def test_recover_removed_source_and_later_partial_export_without_losing_other_clips(self):
        job=self.job(24,'b'*32);job.pop('draft')
        job['completed']=10;job['info']['bytes']=7
        durable_storage.write_json(self.root/'jobs'/f"{job['id']}.json",job)
        durable_storage.write_json(self.root/'jobs'/f"{job['id']}.checkpoint.json",{'source':{'bytes':7,'modified':12345}})
        Path(job['payload']['path']).unlink()
        first=[{**s,'start':s['start']-.1,'end':s['end']+.2} for s in job['segments']]
        partial=[{**first[1],'end':first[1]['end']+.1}]
        for ident,created,rows,status in [('c'*32,20,first,'complete'),('d'*32,30,partial,'complete'),('e'*32,40,[{'start':0,'end':90}],'cancelled')]:
            export={'id':ident,'kind':'export','status':status,'created':created,'completed':created+1,'person':'검증',
                    'payload':{'path':job['payload']['path'],'analysis_id':job['id'],'segments':rows,'review_confirmed':True}}
            durable_storage.write_json(self.root/'jobs'/f'{ident}.json',export)
        report=L.recover_exports([self.root],'검증')
        self.assertEqual(report['completed_exports'],2);self.assertEqual(report['records'][0]['confirmed'],3)
        record=durable_storage.read_json(self.root/'training'/'edits'/f"{job['id']}.json")
        self.assertEqual(record['source_identity'],{'bytes':7,'modified':12345})
        self.assertEqual([s['end'] for s in record['confirmed']],[first[0]['end'],partial[0]['end'],first[2]['end']])
        self.assertFalse(record['source_available_at_import']);self.assertEqual(len(record['exports']),2)
        L.recover_exports([self.root],'검증')
        self.assertEqual(L.summary(job)['files'],1,'repeat recovery must not multiply examples')

    def test_recovery_links_legacy_exports_and_preserves_newer_explicit_registration(self):
        job=self.job(24,'b'*32);job['completed']=10;job['info']['bytes']=7
        durable_storage.write_json(self.root/'jobs'/f"{job['id']}.json",job)
        export={'id':'c'*32,'kind':'export','status':'complete','created':20,'completed':21,'person':'검증',
                'payload':{'path':job['payload']['path'],'segments':job['segments'],'review_confirmed':True}}
        durable_storage.write_json(self.root/'jobs'/f"{export['id']}.json",export)
        L.handle({'id':job['id'],'command':'save','review_confirmed':True})
        target=self.root/'training'/'edits'/f"{job['id']}.json";before=target.read_bytes()
        report=L.recover_exports([self.root],'검증')
        self.assertTrue(report['records'][0]['preserved_newer_registration']);self.assertEqual(target.read_bytes(),before)


class ExportSafetyTests(unittest.TestCase):
    def test_conflict_names_and_atomic_no_replace(self):
        parent=E.BASE/'studio'/'data'/'qa';parent.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=parent) as directory:
            root=Path(directory);past=root/'20261024_120000_abcdef';past.mkdir()
            a=root/'방송 검증 0002.ts';a.write_bytes(b'original')
            b=past/'방송 검증 0003.ts';b.write_bytes(b'previous')
            unrelated=root/'other';unrelated.mkdir();(unrelated/a.name).write_bytes(b'not scanned')
            payload={'output':str(root),'filename_prefix':'방송 검증','start_number':2,'segments':[{},{}]}
            result=E.export_conflicts(payload)
            self.assertEqual(result['count'],2);self.assertEqual(set(result['paths']),{str(a),str(b)})
            key=result['key'];a.write_bytes(b'updated original')
            self.assertNotEqual(E.export_conflicts(payload)['key'],key)
            part=root/'partial.ts';part.write_bytes(b'new')
            with self.assertRaises(FileExistsError):E.commit_export(part,a)
            self.assertEqual(a.read_bytes(),b'updated original');self.assertTrue(part.exists())
            dest=root/'new.ts';E.commit_export(part,dest)
            self.assertEqual(dest.read_bytes(),b'new');self.assertFalse(part.exists())


if __name__=='__main__':unittest.main()
