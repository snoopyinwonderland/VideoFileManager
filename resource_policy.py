"""Switch this application's CPU use without interrupting active media jobs."""
import os
import subprocess
import threading
import process_guard

_lock=threading.RLock()
_mode='background'
_base_mask=None
_workers={}
_worker_modes={}
_revision=0


def configure_environment():
    # Small numerical operations remain bounded; expensive engines have explicit controls.
    for key in ('OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','NUMEXPR_NUM_THREADS'):
        os.environ[key]='1'


def limited_mask(available,total):
    bits=[1<<i for i in range(available.bit_length()) if available & (1<<i)]
    if not bits:
        raise ValueError('사용 가능한 CPU가 없습니다.')
    return sum(bits[-min(len(bits),2,max(1,total//4)):])


def _windows_process(pid=None,mask=None,priority=None):
    import ctypes
    from ctypes import wintypes
    kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    kernel.GetCurrentProcess.restype=wintypes.HANDLE
    kernel.OpenProcess.argtypes=[wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]
    kernel.OpenProcess.restype=wintypes.HANDLE
    kernel.CloseHandle.argtypes=[wintypes.HANDLE]
    kernel.GetProcessAffinityMask.argtypes=[wintypes.HANDLE,ctypes.POINTER(ctypes.c_size_t),ctypes.POINTER(ctypes.c_size_t)]
    kernel.GetProcessAffinityMask.restype=wintypes.BOOL
    kernel.SetProcessAffinityMask.argtypes=[wintypes.HANDLE,ctypes.c_size_t]
    kernel.SetProcessAffinityMask.restype=wintypes.BOOL
    kernel.SetPriorityClass.argtypes=[wintypes.HANDLE,wintypes.DWORD]
    kernel.SetPriorityClass.restype=wintypes.BOOL
    kernel.GetPriorityClass.argtypes=[wintypes.HANDLE]
    kernel.GetPriorityClass.restype=wintypes.DWORD
    handle=kernel.GetCurrentProcess() if pid is None else kernel.OpenProcess(0x0600,False,pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if priority is not None and not kernel.SetPriorityClass(handle,priority):
            raise ctypes.WinError(ctypes.get_last_error())
        if mask is not None and not kernel.SetProcessAffinityMask(handle,mask):
            raise ctypes.WinError(ctypes.get_last_error())
        actual,system=ctypes.c_size_t(),ctypes.c_size_t()
        if not kernel.GetProcessAffinityMask(handle,ctypes.byref(actual),ctypes.byref(system)):
            raise ctypes.WinError(ctypes.get_last_error())
        actual_priority=kernel.GetPriorityClass(handle)
        if not actual_priority:
            raise ctypes.WinError(ctypes.get_last_error())
        if (mask is not None and actual.value!=mask) or (priority is not None and actual_priority!=priority):
            raise RuntimeError('처리 속도 설정을 확인하지 못했습니다.')
        return {'affinity_mask':actual.value,'priority_class':actual_priority}
    finally:
        if pid is not None:kernel.CloseHandle(handle)


def _limits(mode):
    mask=_base_mask if mode=='fast' else limited_mask(_base_mask,os.cpu_count() or 1)
    return mask,0x20 if mode=='fast' else 0x4000


def _clean_workers():
    for pid,process in list(_workers.items()):
        if process.poll() is not None:
            _workers.pop(pid,None);_worker_modes.pop(pid,None)


def set_mode(mode):
    global _mode,_base_mask,_revision
    if mode not in ('background','fast'):
        raise ValueError('처리 속도는 다른 작업 우선 또는 Fast를 선택하세요.')
    with _lock:
        if os.name=='nt':
            if _base_mask is None:_base_mask=_windows_process()['affinity_mask']
            _clean_workers()
            mask,priority=_limits(mode)
            previous=_limits(_mode)
            changed=[]
            try:
                _windows_process(mask=mask,priority=priority)
                for process in _workers.values():
                    changed.append(process)
                    try:
                        _windows_process(process.pid,mask,priority)
                    except OSError:
                        if process.poll() is None:raise
            except Exception:
                _windows_process(mask=previous[0],priority=previous[1])
                for process in changed:
                    try:_windows_process(process.pid,*previous)
                    except (OSError,RuntimeError):pass
                raise
        _mode=mode
        _revision+=1
        return status()


def configure_background():
    return set_mode('background')


def ai_threads():
    with _lock:
        return min(4,_base_mask.bit_count() if _base_mask else os.cpu_count() or 1) if _mode=='fast' else 1


def ffmpeg_threads():
    with _lock:return 0 if _mode=='fast' else 1


def worker_flags():
    with _lock:
        return (subprocess.CREATE_NO_WINDOW | (subprocess.NORMAL_PRIORITY_CLASS if _mode=='fast' else subprocess.BELOW_NORMAL_PRIORITY_CLASS)) if os.name=='nt' else 0


def popen(args,**kwargs):
    with _lock:
        _clean_workers()
        kwargs['creationflags']=worker_flags()
        process=subprocess.Popen(args,**kwargs)
        try:process_guard.attach(process.pid)
        except OSError:
            if process.poll() is None:
                process.kill();process.wait();raise
        if os.name=='nt' and _base_mask is not None:
            try:_windows_process(process.pid,*_limits(_mode))
            except (OSError,RuntimeError):
                if process.poll() is None:
                    process.kill();process.wait();raise
        _workers[process.pid]=process;_worker_modes[process.pid]=_mode
        return process


def release(process):
    with _lock:
        _workers.pop(process.pid,None);_worker_modes.pop(process.pid,None)


def run(args,timeout=120):
    process=popen(args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    try:
        with process:
            try:out,err=process.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                process.kill();process.communicate();raise
            return subprocess.CompletedProcess(args,process.returncode,out,err)
    finally:release(process)


def status():
    with _lock:
        _clean_workers()
        total=os.cpu_count() or 1
        mask=_limits(_mode)[0] if _base_mask is not None else None
        return {'mode':_mode,'revision':_revision,'active':os.name=='nt' and _base_mask is not None,
                'worker_threads':ai_threads(),'ffmpeg_threads':ffmpeg_threads(),
                'logical_cpus':total,'cpu_limit':mask.bit_count() if mask else total,
                'affinity_mask':mask,'priority':'normal' if _mode=='fast' else 'below_normal',
                'pending_worker_settings':any(value!=_mode for value in _worker_modes.values())}
