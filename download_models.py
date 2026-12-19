"""Download public inference models; never uploads any local media."""
from pathlib import Path
import hashlib
import json
import urllib.request

ROOT = Path(__file__).resolve().parent / 'models'
MODELS = {
    'yunet.onnx': 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx',
    'sface.onnx': 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx',
    'speaker.onnx': 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34.onnx',
    'silero.onnx': 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
}

def main():
    ROOT.mkdir(exist_ok=True)
    manifest = {}
    for name, url in MODELS.items():
        dest = ROOT / name
        if not dest.exists():
            print('Downloading', name, flush=True)
            temporary = dest.with_suffix('.download')
            with urllib.request.urlopen(url, timeout=60) as src, temporary.open('wb') as out:
                while chunk := src.read(1024 * 1024):
                    out.write(chunk)
            if temporary.stat().st_size < 100_000:
                raise RuntimeError(f'Invalid model download: {name}')
            temporary.replace(dest)
        digest = hashlib.sha256(dest.read_bytes()).hexdigest()
        manifest[name] = {'url': url, 'bytes': dest.stat().st_size, 'sha256': digest}
        print(name, dest.stat().st_size, flush=True)
    (ROOT / 'sources.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')

if __name__ == '__main__':
    main()
