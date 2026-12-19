"""Resource limits must leave desktop capacity and follow helper processes."""
import json
import os
import subprocess
import sys
import unittest
from unittest.mock import patch

import resource_policy


class ResourcePolicyTests(unittest.TestCase):
    def test_limits_respect_allowed_cpus_and_leave_other_capacity(self):
        for total,available in ((12,0xfff),(8,0b10101010),(4,0b1111),(2,0b11),(1,1)):
            with self.subTest(total=total,available=available):
                mask=resource_policy.limited_mask(available,total)
                self.assertEqual(mask & available,mask)
                self.assertGreaterEqual(mask.bit_count(),1)
                self.assertLessEqual(mask.bit_count(),2)
                if available.bit_count()>1:self.assertLess(mask.bit_count(),available.bit_count())
        first=resource_policy.limited_mask(0xfff,12)
        self.assertEqual(resource_policy.limited_mask(first,12),first)

    def test_native_library_limits_are_local_environment_values(self):
        with patch.dict(os.environ,{},clear=True):
            resource_policy.configure_environment()
            self.assertEqual(os.environ['OPENBLAS_NUM_THREADS'],'1')
            self.assertEqual(os.environ['OMP_NUM_THREADS'],'1')

    @unittest.skipUnless(os.name=='nt','Windows process policy')
    def test_separate_process_and_child_are_below_normal_and_share_cpu_limits(self):
        inspect_child='''import ctypes,json
from ctypes import wintypes
k=ctypes.WinDLL('kernel32',use_last_error=True)
k.GetCurrentProcess.restype=wintypes.HANDLE
k.GetProcessAffinityMask.argtypes=[wintypes.HANDLE,ctypes.POINTER(ctypes.c_size_t),ctypes.POINTER(ctypes.c_size_t)]
k.GetPriorityClass.argtypes=[wintypes.HANDLE]
k.GetPriorityClass.restype=wintypes.DWORD
a,s=ctypes.c_size_t(),ctypes.c_size_t()
h=k.GetCurrentProcess()
assert k.GetProcessAffinityMask(h,ctypes.byref(a),ctypes.byref(s))
print(json.dumps({'affinity_mask':a.value,'priority':k.GetPriorityClass(h)}))
'''
        script='''import json,subprocess,sys,resource_policy
limits=resource_policy.configure_background()
child=subprocess.run([sys.executable,'-c',sys.argv[1]],capture_output=True,text=True,check=True,creationflags=resource_policy.worker_flags())
print(json.dumps({'parent':limits,'child':json.loads(child.stdout)}))
'''
        process=subprocess.run([sys.executable,'-c',script,inspect_child],capture_output=True,text=True,
                               check=True,timeout=20,creationflags=resource_policy.worker_flags())
        result=json.loads(process.stdout)
        self.assertTrue(result['parent']['active'])
        self.assertLessEqual(result['parent']['cpu_limit'],2)
        self.assertEqual(result['child']['priority'],0x4000)
        self.assertEqual(result['child']['affinity_mask'],result['parent']['affinity_mask'])

    @unittest.skipUnless(os.name=='nt','Windows process policy')
    def test_fast_and_background_update_running_helpers_without_restarting_them(self):
        script='''import json,subprocess,sys,resource_policy as r
original=r._windows_process()
background=r.configure_background()
p=r.popen([sys.executable,'-c','import sys; sys.stdin.buffer.read()'],stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
    first=r._windows_process(p.pid)
    fast=r.set_mode('fast')
    fast_child=r._windows_process(p.pid)
    back=r.set_mode('background')
    back_child=r._windows_process(p.pid)
    try:r.set_mode('invalid')
    except ValueError:pass
    else:raise AssertionError('Invalid mode accepted')
    print(json.dumps({'original':original,'background':background,'first':first,'fast':fast,'fast_child':fast_child,'back':back,'back_child':back_child,'still_alive':p.poll() is None,'final':r.status()}))
finally:
    p.communicate(input=b'',timeout=10);r.release(p)
'''
        process=subprocess.run([sys.executable,'-c',script],capture_output=True,text=True,check=True,
                               timeout=25,creationflags=resource_policy.worker_flags())
        result=json.loads(process.stdout)
        self.assertTrue(result['still_alive'])
        self.assertEqual(result['first']['affinity_mask'],result['background']['affinity_mask'])
        self.assertEqual(result['fast']['affinity_mask'],result['original']['affinity_mask'])
        self.assertEqual(result['fast_child']['affinity_mask'],result['original']['affinity_mask'])
        self.assertEqual(result['fast_child']['priority_class'],0x20)
        self.assertEqual(result['back_child']['affinity_mask'],result['background']['affinity_mask'])
        self.assertEqual(result['back_child']['priority_class'],0x4000)
        self.assertEqual(result['final']['mode'],'background')
        self.assertEqual(result['final']['revision'],result['back']['revision'])


if __name__=='__main__':unittest.main()
