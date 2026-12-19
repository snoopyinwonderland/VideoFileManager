"""Keep the local server available after an unexpected process exit."""
import argparse
import ctypes
import hashlib
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.request
import uuid

import durable_storage


def health(port):
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health',timeout=2) as response:
            value=json.load(response)
            return value if value.get('application')=='tv-cutter' else None
    except Exception:return None


def singleton(key):
    if os.name!='nt':return None
    from ctypes import wintypes
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.CreateMutexW.argtypes=[ctypes.c_void_p,wintypes.BOOL,wintypes.LPCWSTR]
    kernel.CreateMutexW.restype=wintypes.HANDLE
    handle=kernel.CreateMutexW(None,False,'Local\\TV_Cutter_Supervisor_'+hashlib.sha256(key.encode()).hexdigest()[:24])
    if not handle:raise ctypes.WinError(ctypes.get_last_error())
    if ctypes.get_last_error()==183:
        kernel.CloseHandle.argtypes=[wintypes.HANDLE];kernel.CloseHandle(handle)
        return False
    return handle


def main(port=8766,data=None):
    base=Path(__file__).resolve().parent
    data=Path(data or base/'data').resolve()
    data.mkdir(parents=True,exist_ok=True)
    mutex=singleton(str(data)+':'+str(port))
    if mutex is False:return
    nonce=uuid.uuid4().hex
    logs=data/'logs';logs.mkdir(exist_ok=True)
    logger=logging.getLogger('supervisor');logger.setLevel(logging.INFO)
    handler=RotatingFileHandler(logs/'supervisor.log',maxBytes=2_000_000,backupCount=4,encoding='utf-8')
    handler.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'));logger.addHandler(handler)
    state_file=data/'supervisor.json';stop_file=data/'supervisor-stop.json'
    child=None;stdout=None;stderr=None;failures=0

    def stopped():
        try:return durable_storage.read_json(stop_file).get('nonce')==nonce
        except (OSError,ValueError):return False

    def publish(**values):
        durable_storage.write_json(state_file,{'pid':os.getpid(),'nonce':nonce,'port':port,'updated':time.time(),**values})

    logger.info('Supervisor started pid=%s port=%s',os.getpid(),port)
    try:
        while not stopped():
            if child is None and health(port):
                publish(status='monitoring_existing')
                time.sleep(2)
                continue
            # A slow but listening server must not be replaced by a second server.
            if child is None:
                with socket.socket() as probe:
                    probe.settimeout(1)
                    if probe.connect_ex(('127.0.0.1',port))==0:
                        publish(status='waiting_for_port');time.sleep(2);continue
                stamp=time.strftime('%Y%m%d_%H%M%S')+'_'+uuid.uuid4().hex[:6]
                stdout=(logs/f'server_{stamp}.stdout.log').open('ab',buffering=0)
                stderr=(logs/f'server_{stamp}.stderr.log').open('ab',buffering=0)
                env=dict(os.environ,TV_CUTTER_DATA=str(data),TV_CUTTER_SUPERVISOR_NONCE=nonce,TV_CUTTER_SUPERVISOR_PID=str(os.getpid()))
                flags=subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS if os.name=='nt' else 0
                child=subprocess.Popen([sys.executable,'-X','utf8','-X','faulthandler',str(base/'server.py'),'--port',str(port)],
                    cwd=base,stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr,env=env,creationflags=flags)
                started=time.monotonic()
                logger.info('Server started pid=%s stdout=%s stderr=%s',child.pid,stdout.name,stderr.name)
                publish(status='running',server_pid=child.pid,stderr=str(stderr.name))
            code=child.poll()
            if code is None:
                if not getattr(child,'actual_pid',None):
                    actual=health(port)
                    if actual and actual.get('supervisor_pid')==os.getpid():
                        child.actual_pid=actual['pid']
                        publish(status='running',server_pid=child.actual_pid,launcher_pid=child.pid,stderr=str(stderr.name))
                time.sleep(1);continue
            lifetime=time.monotonic()-started
            stdout.close();stderr.close();stdout=None;stderr=None
            logger.warning('Server exited pid=%s code=%s lifetime=%.1fs intentional=%s',child.pid,code,lifetime,stopped())
            child=None
            if stopped():break
            failures=failures+1 if lifetime<30 else 1
            delay=min(30,2**min(failures,5))
            publish(status='restarting',exit_code=code,retry_seconds=delay)
            for _ in range(delay):
                if stopped():break
                time.sleep(1)
    finally:
        publish(status='stopped')
        logger.info('Supervisor stopped')
        if stdout:stdout.close()
        if stderr:stderr.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--port',type=int,default=8766);parser.add_argument('--data-root')
    args=parser.parse_args();main(args.port,args.data_root)
