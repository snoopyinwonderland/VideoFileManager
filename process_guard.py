"""Close this app's helper processes if the owning server dies on Windows."""
import os
import threading

_handle=None
_lock=threading.Lock()


def attach(pid):
    global _handle
    if os.name!='nt':return
    import ctypes as C
    from ctypes import wintypes as W
    class Basic(C.Structure):
        _fields_=[('PerProcessUserTimeLimit',C.c_int64),('PerJobUserTimeLimit',C.c_int64),('LimitFlags',W.DWORD),
                  ('MinimumWorkingSetSize',C.c_size_t),('MaximumWorkingSetSize',C.c_size_t),
                  ('ActiveProcessLimit',W.DWORD),('Affinity',C.c_size_t),('PriorityClass',W.DWORD),('SchedulingClass',W.DWORD)]
    class IO(C.Structure):
        _fields_=[(name,C.c_uint64) for name in ('ReadOperationCount','WriteOperationCount','OtherOperationCount','ReadTransferCount','WriteTransferCount','OtherTransferCount')]
    class Extended(C.Structure):
        _fields_=[('BasicLimitInformation',Basic),('IoInfo',IO),('ProcessMemoryLimit',C.c_size_t),
                  ('JobMemoryLimit',C.c_size_t),('PeakProcessMemoryUsed',C.c_size_t),('PeakJobMemoryUsed',C.c_size_t)]
    kernel=C.WinDLL('kernel32',use_last_error=True)
    kernel.CreateJobObjectW.argtypes=[C.c_void_p,W.LPCWSTR];kernel.CreateJobObjectW.restype=W.HANDLE
    kernel.SetInformationJobObject.argtypes=[W.HANDLE,C.c_int,C.c_void_p,W.DWORD];kernel.SetInformationJobObject.restype=W.BOOL
    kernel.OpenProcess.argtypes=[W.DWORD,W.BOOL,W.DWORD];kernel.OpenProcess.restype=W.HANDLE
    kernel.AssignProcessToJobObject.argtypes=[W.HANDLE,W.HANDLE];kernel.AssignProcessToJobObject.restype=W.BOOL
    kernel.CloseHandle.argtypes=[W.HANDLE]
    with _lock:
        if _handle is None:
            handle=kernel.CreateJobObjectW(None,None)
            if not handle:raise C.WinError(C.get_last_error())
            info=Extended();info.BasicLimitInformation.LimitFlags=0x2000
            if not kernel.SetInformationJobObject(handle,9,C.byref(info),C.sizeof(info)):
                error=C.get_last_error();kernel.CloseHandle(handle);raise C.WinError(error)
            _handle=handle
        process=kernel.OpenProcess(0x0101,False,pid)
        if not process:raise C.WinError(C.get_last_error())
        try:
            if not kernel.AssignProcessToJobObject(_handle,process):raise C.WinError(C.get_last_error())
        finally:kernel.CloseHandle(process)
