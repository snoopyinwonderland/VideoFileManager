from pathlib import Path
import sys
import tempfile
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parent))
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
import news_models as N
E=N.E


class NewsModelTests(unittest.TestCase):
    def test_intro_requires_consistent_sequence_and_the_selected_face(self):
        template={'duration':15}
        matched=[[10,0],[12,2],[14,4]]
        self.assertEqual(N.opening_interval(matched,[[23,24]],template,0,100),[[10,25]])
        self.assertEqual(N.opening_interval(matched,[],template,0,100),[])
        self.assertEqual(N.opening_interval([[3,0],[8,1],[14,2]],[[20,21]],template,0,100),[])

    def test_ambiguous_voice_is_not_assumed_to_be_a_different_person_and_cache_replays(self):
        root=Path(__file__).resolve().parent/'data'/'qa';root.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as directory:
            data=Path(directory);(data/'jobs').mkdir();source=data/'source.ts';source.write_bytes(b'test')
            turns=[SimpleNamespace(start=.1,end=2,speaker=0),SimpleNamespace(start=3,end=4,speaker=1)]
            class Result:
                def sort_by_start_time(self):return turns
            class SD:
                def process(self,samples):return Result()
            class Model:
                def voice_vector(self,samples):return E.np.array([1,0] if float(E.np.mean(samples))<1.5 else [.75,.66],E.np.float32)
            audio=E.np.ones(4*16000,E.np.float32);audio[3*16000:]=2
            job={'id':uuid.uuid4().hex,'cancel':False}
            with patch.object(E,'DATA',data),patch.object(E,'models',return_value=Model()),patch.object(N,'diarizer',return_value=SD()),patch.object(E,'audio_samples',return_value=audio) as read:
                first=N.refine_voice(str(source),[[0,1]],E.np.array([1,0],E.np.float32),.8,0,4,job)
                second=N.refine_voice(str(source),[[0,1]],E.np.array([1,0],E.np.float32),.8,0,4,job)
                self.assertEqual(first,([[.1,2]],[],[[3,4]]));self.assertEqual(first,second);read.assert_called_once()


if __name__=='__main__':unittest.main()
