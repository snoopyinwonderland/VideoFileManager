"""Resolve export windows without shifting edits when rolling buffers disappear."""
import engine as E
import joined_source as J


class ExportSource:
    def __init__(self,path):
        self.path=path;self.joined=J.is_joined(path);self.blocked={}
        if self.joined:
            value=J.load(path,allow_unavailable=True)
            self.info=value['info'];self.parts=value['parts']
            self.blocked={p['path']:p for p in value.get('unavailable_sources',[])}
        else:self.info=E.metadata(path);self.parts=[]

    def remember(self,items):
        self.blocked.update((p['path'],p) for p in items)

    def verify(self,parts):
        valid=True
        for part in parts:
            lost=J.unavailable(part)
            if lost:self.blocked[part['path']]=lost;valid=False
        return valid

    def window(self,start,end):
        if not self.joined:return {'ranges':[[start,end]],'parts':[],'seek':start,'duration':end-start}
        candidates=[p for p in self.parts if p['start']<end and p['end']>start]
        self.verify(candidates)
        parts=[p for p in candidates if p['path'] not in self.blocked]
        ranges=[[max(start,p['start']),min(end,p['end'])] for p in parts]
        return {'ranges':ranges,'parts':parts,'seek':ranges[0][0]-parts[0]['start'] if parts else 0,
                'duration':sum(b-a for a,b in ranges)}

    def input(self,window,playlist):
        if not self.joined:return ['-i',self.path]
        if len(window['parts'])==1:return ['-i',window['parts'][0]['path']]
        return ['-f','concat','-safe','0','-i',str(J.write_playlist(playlist,window['parts']))]


def audio_window(window,start,end,muted):
    """Map the original voice limits to the surviving, compacted output."""
    offset=0;kept=[]
    for a,b in window['ranges']:
        left=max(a,start);right=min(b,end)
        if left<right:kept.append([offset+left-a,offset+right-a])
        offset+=b-a
    if muted or not kept:return 0,window['duration'],True
    return kept[0][0],kept[-1][1],False


def encode_clip(job,source,start,end,audio_start,audio_end,muted,mode,part,playlist,progress,message):
    """Retry only when a contributing buffer disappears or is replaced."""
    try:
        while True:
            E.check_cancel(job)
            window=source.window(start,end)
            if not window['ranges']:return window
            part.unlink(missing_ok=True)
            length=window['duration']
            codec=['-c','copy'] if mode=='copy' else E.accurate_video_codec(source.info['fps'])
            if mode=='accurate':
                codec+=['-force_key_frames',f'expr:gte(t,{max(0,length-2/source.info["fps"]):.8f})']
            aa,ab,silent=audio_window(window,audio_start,audio_end,muted)
            if silent and source.info.get('has_audio'):codec+=['-af','volume=0']
            elif mode=='accurate' and source.info.get('has_audio') and (abs(aa)>.000001 or abs(ab-length)>.000001):
                speech=ab-aa;delay=round(aa*1000)
                codec+=['-af',f'asetpts=N/SR/TB,atrim=start={aa}:end={ab},asetpts=PTS-STARTPTS,afade=t=in:d=0.01,afade=t=out:st={max(0,speech-.02)}:d=0.02,adelay={delay}:all=1,apad=whole_dur={length},asetpts=N/SR/TB']
            args=E.ffmpeg_arguments(['-n','-ss',str(window['seek']),*source.input(window,playlist),
                '-t',str(length),'-map','0:v:0','-map','0:a:0?',*codec,'-avoid_negative_ts','make_zero','-f','mpegts',str(part)])
            with (part.parent/'export.log').open('ab') as log:
                process=E.resource_policy.popen(args,stdout=E.subprocess.DEVNULL,stderr=log)
                try:
                    while process.poll() is None:
                        E.check_cancel(job);E.job_update(job,progress=progress,message=message)
                        E.time.sleep(.8)
                    # FFmpeg can report success after ending early on a missing concat input.
                    if not source.verify(window['parts']):continue
                    if process.returncode:raise ValueError('영상 저장 실패. 출력 폴더의 export.log를 확인하세요.')
                    if not part.exists() or part.stat().st_size<1024:raise ValueError('출력 영상이 비어 있습니다.')
                    return window
                finally:
                    if process.poll() is None:process.kill();process.wait()
                    E.resource_policy.release(process)
    finally:
        playlist.unlink(missing_ok=True)
