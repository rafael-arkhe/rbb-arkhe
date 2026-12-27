"""Testes unitários de limpeza de recursos CUDA em ops/verification/wsl/smoke-cuda.py."""

import importlib.util
import pathlib
from unittest import mock

import pytest

SMOKE_CUDA_PATH = pathlib.Path(__file__).with_name("smoke-cuda.py")


def _load_smoke_cuda():
    spec = importlib.util.spec_from_file_location("rbb_smoke_cuda", SMOKE_CUDA_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _FakeCudaDriver:
    def __init__(self, expected_output, *, fail_on_launch=False):
        self.expected_output = expected_output
        self.fail_on_launch = fail_on_launch
        self.calls = []
        self._alloc_addrs = [0x4000, 0x5000, 0x6000, 0x7000]
        self._alloc_idx = 0

    def cuInit(self, flags):
        self.calls.append(("cuInit", flags))
        return 0

    def cuDeviceGet(self, dev_ptr, ordinal):
        dev_ptr._obj.value = ordinal
        self.calls.append(("cuDeviceGet", ordinal))
        return 0

    def cuDriverGetVersion(self, ver_ptr):
        ver_ptr._obj.value = 12040
        self.calls.append(("cuDriverGetVersion",))
        return 0

    def cuDeviceGetName(self, name_buf, length, dev):
        name_buf.value = b"Fake CUDA GPU"
        self.calls.append(("cuDeviceGetName", length, dev.value))
        return 0

    def cuCtxCreate_v2(self, ctx_ptr, flags, dev):
        ctx_ptr._obj.value = 0x1000
        self.calls.append(("cuCtxCreate_v2", flags, dev.value))
        return 0

    def cuModuleLoadData(self, mod_ptr, ptx_ptr):
        mod_ptr._obj.value = 0x2000
        self.calls.append(("cuModuleLoadData", ptx_ptr.value))
        return 0

    def cuModuleGetFunction(self, fn_ptr, mod, name):
        fn_ptr._obj.value = 0x3000
        self.calls.append(("cuModuleGetFunction", mod.value, name))
        return 0

    def cuMemAlloc_v2(self, ptr, nbytes):
        addr = self._alloc_addrs[self._alloc_idx]
        self._alloc_idx += 1
        ptr._obj.value = addr
        self.calls.append(("cuMemAlloc_v2", addr, nbytes.value))
        return 0

    def cuMemcpyHtoD_v2(self, dst, src, nbytes):
        self.calls.append(("cuMemcpyHtoD_v2", dst.value, nbytes.value))
        return 0

    def cuLaunchKernel(self, *args):
        self.calls.append(("cuLaunchKernel",))
        return 700 if self.fail_on_launch else 0

    def cuCtxSynchronize(self):
        self.calls.append(("cuCtxSynchronize",))
        return 0

    def cuMemcpyDtoH_v2(self, dst, src, nbytes):
        for idx, val in enumerate(self.expected_output):
            dst[idx] = val
        self.calls.append(("cuMemcpyDtoH_v2", src.value, nbytes.value))
        return 0

    def cuMemFree_v2(self, ptr):
        self.calls.append(("cuMemFree_v2", ptr.value))
        return 0

    def cuModuleUnload(self, mod):
        self.calls.append(("cuModuleUnload", mod.value))
        return 0

    def cuCtxDestroy_v2(self, ctx):
        self.calls.append(("cuCtxDestroy_v2", ctx.value))
        return 0


def test_smoke_cuda_calls_memfree_and_module_unload(capsys):
    smoke = _load_smoke_cuda()
    assert smoke.PTX.endswith(b"\0"), "PTX deve conter terminador nulo explícito"

    expected = [0.0, 3.0, 0.0]
    fake_cuda = _FakeCudaDriver(expected)

    with mock.patch.object(smoke.c, "CDLL", return_value=fake_cuda):
        smoke.main()

    cleanup_calls = [
        call
        for call in fake_cuda.calls
        if call[0] in {"cuMemFree_v2", "cuModuleUnload", "cuCtxDestroy_v2"}
    ]
    assert cleanup_calls == [
        ("cuMemFree_v2", 0x7000),
        ("cuMemFree_v2", 0x6000),
        ("cuMemFree_v2", 0x5000),
        ("cuMemFree_v2", 0x4000),
        ("cuModuleUnload", 0x2000),
        ("cuCtxDestroy_v2", 0x1000),
    ]
    out = capsys.readouterr().out
    assert '"status": "PASS"' in out


def test_smoke_cuda_cleans_up_on_kernel_launch_error():
    smoke = _load_smoke_cuda()
    fake_cuda = _FakeCudaDriver([0.0, 3.0, 0.0], fail_on_launch=True)

    with (
        mock.patch.object(smoke.c, "CDLL", return_value=fake_cuda),
        pytest.raises(
            RuntimeError, match="CUDA call cuLaunchKernel failed with status code 700"
        ),
    ):
        smoke.main()

    cleanup_calls = [
        call
        for call in fake_cuda.calls
        if call[0] in {"cuMemFree_v2", "cuModuleUnload", "cuCtxDestroy_v2"}
    ]
    assert cleanup_calls == [
        ("cuMemFree_v2", 0x7000),
        ("cuMemFree_v2", 0x6000),
        ("cuMemFree_v2", 0x5000),
        ("cuMemFree_v2", 0x4000),
        ("cuModuleUnload", 0x2000),
        ("cuCtxDestroy_v2", 0x1000),
    ]
