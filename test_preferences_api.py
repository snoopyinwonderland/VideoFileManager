import http.client
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

import engine
import server


class PreferenceRequestTests(unittest.TestCase):
    def setUp(self):
        parent=engine.BASE/'data'/'qa';parent.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(dir=parent)
        self.root=Path(self.temp.name)
        self.settings=patch.object(server,'UI_SETTINGS_FILE',self.root/'ui_settings.json')
        self.settings.start()
        self.http=server.LocalServer(('127.0.0.1',0),server.Handler)
        self.port=patch.object(server,'PORT',self.http.server_address[1]);self.port.start()
        self.thread=threading.Thread(target=self.http.serve_forever,daemon=True);self.thread.start()
        server.save_ui_settings({'output':str(self.root.resolve())})

    def tearDown(self):
        self.http.shutdown();self.http.server_close();self.thread.join()
        self.port.stop();self.settings.stop();self.temp.cleanup()

    def post(self,route,payload):
        connection=http.client.HTTPConnection('127.0.0.1',self.http.server_address[1],timeout=5)
        try:
            connection.request('POST',route,json.dumps(payload).encode(),{'Content-Type':'application/json','X-Local-Token':server.TOKEN})
            response=connection.getresponse();return response.status,json.loads(response.read())
        finally:connection.close()

    def test_analysis_request_remembers_padding_even_without_settings_autosave(self):
        source=self.root/'fixture.ts';source.write_bytes(b'fixture')
        payload={'path':str(source),'padding_before_frames':7,'padding_after_frames':28}
        with patch.object(engine,'create_job',return_value='a'*32) as create:
            status,result=self.post('/api/analyze',payload)
            self.assertEqual(status,200,result);self.assertEqual(result['id'],'a'*32);create.assert_called_once()
        expected={'output':str(self.root.resolve()),'padding_before_frames':7,'padding_after_frames':28}
        self.assertEqual(server.ui_settings(),expected)
        with patch.object(engine,'create_job') as create:
            status,_=self.post('/api/analyze',{**payload,'padding_after_frames':1.5})
            self.assertEqual(status,400);create.assert_not_called()
        self.assertEqual(server.ui_settings(),expected,'An invalid edit cannot replace the last saved values')

    def test_queue_add_remembers_submitted_edge_values(self):
        records=[{'options':{'padding_before_frames':0,'padding_after_frames':120}}]
        manager=Mock();manager.add.return_value={'entries':[]}
        with patch.object(server,'queue_records',return_value=records),patch.object(server,'queue_manager',return_value=manager):
            status,_=self.post('/api/queue/add',{'settings':{'padding_before_frames':0,'padding_after_frames':120}})
            self.assertEqual(status,200);manager.add.assert_called_once_with(records)
        self.assertEqual(server.ui_settings()['padding_before_frames'],0)
        self.assertEqual(server.ui_settings()['padding_after_frames'],120)


if __name__=='__main__':unittest.main()
