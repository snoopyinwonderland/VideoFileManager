"""Virtual concatenation: keep original buffers in place and persist their order."""
from pathlib import Path
import math
import re
import uuid

import durable_storage
import engine as E

SUFFIX='.tvjoin'


def is_joined(path):
    return str(path).lower().endswith(SUFFIX)


def unavailable(part):
    try:stat=Path(part['path']).stat()
    except FileNotFoundError:return {**part,'reason':'missing'}
    if stat.st_size!=part['bytes'] or stat.st_mtime_ns!=part['modified']:
        return {**part,'reason':'changed'}


def load(path,allow_unavailable=False):
    path=Path(path).resolve()
    if path.parent!=(E.DATA/'sources').resolve():raise ValueError('저장된 연결 영상 목록을 선택하세요.')
    value=durable_storage.read_json(path)
    if value.get('schema')!=1 or not 2<=len(value.get('parts',[]))<=100:
        raise ValueError('연결 영상 목록이 올바르지 않습니다.')
    missing=[item for part in value['parts'] if (item:=unavailable(part))]
    if missing and not allow_unavailable:
        item=missing[0];name=Path(item['path']).name
        raise ValueError(('연결 원본 파일을 찾을 수 없습니다: ' if item['reason']=='missing' else '연결 원본이 변경됐습니다. 녹화를 마친 파일로 다시 연결하세요: ')+name)
    if missing:
        value['unavailable_sources']=missing
        value['info']={**value['info'],'unavailable_sources':missing,
                       'warning':f'{len(missing)}개 buffer 파일이 사라졌거나 내용이 바뀌었습니다. 편집 구간과 원래 시간은 유지하며, 저장할 때 해당 부분만 건너뜁니다.'}
    return value


def quote(path):
    return "'"+str(path).replace('\\','/').replace("'","'\\''")+"'"


def playlist(path,value=None):
    value=value or load(path)
    target=Path(path).with_suffix('.ffconcat')
    return write_playlist(target,value['parts'])


def write_playlist(target,parts):
    target=Path(target)
    # Regenerate from validated local paths rather than trusting an edited list.
    text='ffconcat version 1.0\n'+''.join(f"file {quote(p['path'])}\nduration {p['duration']:.8f}\n" for p in parts)
    if not target.exists() or target.read_text(encoding='utf-8')!=text:
        temp=target.with_name(target.name+'.'+uuid.uuid4().hex+'.tmp')
        try:temp.write_text(text,encoding='utf-8',newline='\n');temp.replace(target)
        finally:temp.unlink(missing_ok=True)
    return target


def codec_key(info):
    video=re.search(r'Video:\s*([^, (]+)',info.get('video',''))
    audio=re.search(r'Audio:\s*([^, (]+).*?(\d+) Hz,\s*([^,]+)',info.get('audio',''))
    return (video[1] if video else info.get('video'),info['width'],info['height'],round(info['fps'],3),
            info.get('has_audio',False),tuple(audio.groups()) if audio else None)


def create(paths):
    if not isinstance(paths,list) or not 2<=len(paths)<=100:raise ValueError('연결할 영상 2~100개를 선택하세요.')
    canonical=[str(Path(p).resolve()) for p in paths]
    if len(set(canonical))!=len(canonical):raise ValueError('같은 파일을 중복해서 연결할 수 없습니다.')
    parts=[];ignored=[];first=None;offset=0
    for path in canonical:
        if is_joined(path):raise ValueError('이미 연결된 목록 대신 원본 영상 파일들을 선택하세요.')
        stat=Path(path).stat()
        if not stat.st_size:ignored.append(path);continue
        info=E.metadata(path)
        if first is None:first=info
        elif codec_key(info)!=codec_key(first):raise ValueError('영상·음성 규격이 다른 파일은 연결할 수 없습니다: '+Path(path).name)
        duration=float(info['duration'])
        if not math.isfinite(duration) or duration<=0:raise ValueError('영상 길이를 확인할 수 없습니다: '+Path(path).name)
        after=Path(path).stat()
        if (stat.st_size,stat.st_mtime_ns)!=(after.st_size,after.st_mtime_ns):
            raise ValueError('파일에 녹화가 진행 중입니다. 완료된 파일로 다시 연결하세요: '+Path(path).name)
        parts.append({'path':path,'bytes':stat.st_size,'modified':stat.st_mtime_ns,'duration':duration,'start':offset,'end':offset+duration})
        offset+=duration
    if len(parts)<2:raise ValueError('0바이트 파일을 제외하고 연결할 영상이 2개 이상 필요합니다.')
    display=Path(parts[0]['path']).stem+f' 외 {len(parts)-1}개 연결'
    metadata={**first,'duration':offset,'bytes':sum(p['bytes'] for p in parts),'joined':True,
              'display_name':display,'parts':parts,'warning':f'{len(parts)}개 원본을 순서대로 연결했습니다. 원본 파일들을 이동·삭제하면 연결 영상을 읽을 수 없습니다.'}
    folder=E.DATA/'sources';folder.mkdir(parents=True,exist_ok=True)
    target=folder/(uuid.uuid4().hex+SUFFIX)
    value={'schema':1,'parts':parts,'info':metadata}
    durable_storage.write_json(target,value);playlist(target,value)
    return {'path':str(target),'info':metadata,'ignored_empty':ignored}
