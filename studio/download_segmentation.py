from pathlib import Path
import hashlib
import json
import tarfile
import urllib.request

ROOT=Path(__file__).resolve().parent/'models'
ROOT.mkdir(exist_ok=True)
url='https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2'
archive=ROOT/'segmentation.tar.bz2'
if not archive.exists():
    with urllib.request.urlopen(url,timeout=60) as response,archive.open('wb') as output:
        while block:=response.read(1024*1024):output.write(block)
with tarfile.open(archive,'r:bz2') as bundle:
    for member in bundle:
        name=Path(member.name).name
        if name in ('model.onnx','model.int8.onnx','LICENSE','README.md') and member.isfile():
            with bundle.extractfile(member) as source,(ROOT/name).open('wb') as output:output.write(source.read())
record={'url':url,'files':{p.name:{'bytes':p.stat().st_size,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in ROOT.glob('*.onnx')}}
(ROOT/'sources.json').write_text(json.dumps(record,indent=2),encoding='utf-8')
print(json.dumps({name:value['bytes'] for name,value in record['files'].items()}))
