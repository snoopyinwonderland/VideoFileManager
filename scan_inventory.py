"""Refresh the filename/size catalog of configured archives without opening media."""
import collections
import json
import os
from pathlib import Path

BASE=Path(__file__).resolve().parent

def main():
    roots=json.loads((BASE/'archive_roots.json').read_text(encoding='utf-8'))
    records=[]
    for root in roots:
        pending=[root]
        count=0
        while pending:
            folder=pending.pop()
            with os.scandir(folder) as entries:
                for entry in entries:
                    if entry.is_dir(follow_symlinks=False):
                        if not os.path.isjunction(entry.path):
                            pending.append(entry.path)
                    elif entry.is_file(follow_symlinks=False):
                        records.append({'root':root,'path':entry.path,'name':entry.name,
                                        'bytes':entry.stat(follow_symlinks=False).st_size,
                                        'extension':Path(entry.name).suffix.lower()})
                        count+=1
        print(json.dumps({'root':root,'files':count},ensure_ascii=False),flush=True)
    assert len({os.path.normcase(r['path']) for r in records})==len(records)
    order={root:i for i,root in enumerate(roots)}
    records.sort(key=lambda r:(order[r['root']],r['path'].casefold()))
    target=BASE/'file_inventory.json'
    temporary=target.with_suffix('.tmp')
    temporary.write_text(json.dumps(records,ensure_ascii=False,indent=2),encoding='utf-8')
    temporary.replace(target)
    print(json.dumps({'total_files':len(records),'extensions':dict(collections.Counter(r['extension'] for r in records))},ensure_ascii=False),flush=True)

if __name__=='__main__':
    main()
