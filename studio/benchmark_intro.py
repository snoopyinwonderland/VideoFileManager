"""Compare current 360p detection with selective 720p detection on an edited intro."""
from pathlib import Path
import json
import subprocess
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import engine as E
from PIL import Image,ImageDraw


def main():
    E.resource_policy.configure_background()
    source=Path(r'W:\TV\2026\Edited\KBS1_20261013_0600 나나 0001.ts')
    target=ROOT/'studio'/'research';target.mkdir(parents=True,exist_ok=True)
    profile=next(p for p in E.profiles() if p['name']=='나나')
    ref=E.np.array(profile['face'],E.np.float32)
    model=E.models()
    args=E.ffmpeg_arguments(['-i',str(source),'-t','16','-an','-vf',
        'bwdif=mode=send_frame,scale=1280:720,fps=1','-pix_fmt','bgr24','-f','rawvideo','pipe:1'])
    rows=[];thumbs=[];started=time.monotonic()
    with (target/'intro-decode.log').open('ab') as log:
        child=E.resource_policy.popen(args,stdout=subprocess.PIPE,stderr=log)
        try:
            while True:
                raw=child.stdout.read(1280*720*3)
                if len(raw)!=1280*720*3:break
                image=E.np.frombuffer(raw,E.np.uint8).reshape(720,1280,3)
                small=E.cv2.resize(image,(640,360))
                model.detector.setScoreThreshold(.8)
                base_faces=model.faces(small)
                base=max((float(model.face_vector(small,f)@ref) for f in base_faces),default=-1)
                model.detector.setScoreThreshold(.65)
                big_faces=model.faces(image)
                high=max((float(model.face_vector(image,f)@ref) for f in big_faces),default=-1)
                row={'second':len(rows),'baseline_score':round(base,4),'highres_score':round(high,4),
                     'baseline_faces':len(base_faces),'highres_faces':len(big_faces)}
                rows.append(row)
                thumb=Image.fromarray(E.cv2.cvtColor(image,E.cv2.COLOR_BGR2RGB)).resize((320,180))
                draw=ImageDraw.Draw(thumb);draw.rectangle((0,155,320,180),fill='black')
                draw.text((4,160),f"{row['second']}s  360p={base:.2f}  720p={high:.2f}",fill='white')
                thumbs.append(thumb)
            if child.wait(timeout=15):raise RuntimeError('Intro decoding failed')
        finally:
            if child.poll() is None:child.kill();child.wait()
            child.stdout.close();E.resource_policy.release(child)
    sheet=Image.new('RGB',(1280,180*((len(thumbs)+3)//4)))
    for i,thumb in enumerate(thumbs):sheet.paste(thumb,((i%4)*320,(i//4)*180))
    sheet.save(target/'intro-comparison.jpg',quality=88)
    report={'source':str(source),'profile':'나나','threshold':.42,'seconds':rows,
            'baseline_hits':sum(r['baseline_score']>=.42 for r in rows),
            'highres_hits':sum(r['highres_score']>=.42 for r in rows),'elapsed':round(time.monotonic()-started,2)}
    (target/'intro-comparison.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(report,ensure_ascii=False))


if __name__=='__main__':main()
