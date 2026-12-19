"""Atomic local records, with a previous copy for interrupted writes."""
import json
import os
from pathlib import Path
import time
import uuid


def _replace(source,target):
    for attempt in range(4):
        try:source.replace(target);return
        except PermissionError:
            if attempt==3:raise
            time.sleep(.05*(attempt+1))


def write_json(path,value,backup=False):
    path=Path(path)
    path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    backup_temp=None
    try:
        with temp.open('w',encoding='utf-8',newline='\n') as output:
            json.dump(value,output,ensure_ascii=False,indent=2,allow_nan=False)
            output.flush();os.fsync(output.fileno())
        if backup and path.exists():
            try:
                old=path.read_bytes()
                json.loads(old)
            except (OSError,ValueError):old=None
            if old is not None:
                backup_temp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.bak.tmp')
                with backup_temp.open('wb') as output:
                    output.write(old);output.flush();os.fsync(output.fileno())
                _replace(backup_temp,path.with_name(path.name+'.bak'))
        _replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)
        if backup_temp:backup_temp.unlink(missing_ok=True)


def read_json(path):
    path=Path(path)
    try:return json.loads(path.read_text(encoding='utf-8'))
    except (OSError,ValueError) as original:
        try:return json.loads(path.with_name(path.name+'.bak').read_text(encoding='utf-8'))
        except (OSError,ValueError):raise original
