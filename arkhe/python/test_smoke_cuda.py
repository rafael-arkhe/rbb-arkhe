"""Testes unitários CPU do probe CUDA WSL2 (`ops/verification/wsl/smoke-cuda.py`)."""

from __future__ import annotations

import contextlib
import ctypes as c
import importlib.util
import io
import json
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[2]
SMOKE_CUDA_PATH = REPO_ROOT / "ops" / "verification" / "wsl" / "smoke-cuda.py"


def _load_smoke_module():
    spec = importlib.util.spec_from_file_location("smoke_cuda", SMOKE_CUDA_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeCudaDriver:
    """Mock determinístico da ABI do driver CUDA via `ctypes.CDLL`."""

    def __init__(self, *, fail_launch: bool = False) -> None:
        self.calls: list[str] = []
        self.allocated: list[int] = []
        self.freed: list[int] = []
        self.next_ptr = 0x1000
        self.launch_block_dims: tuple[int, int, int] | None = None
        self.fail_launch = fail_launch
        self.expected_output = [0.0, 3.0, 0.0]

    def cuInit(self, flags: int) -> int:
        self.calls.append("cuInit")
        return 0

    def cuDeviceGet(self, device_ref: object, ordinal: int) -> int:
        self.calls.append("cuDeviceGet")
        device_ref._obj.value = ordinal
        return 0

    def cuDriverGetVersion(self, version_ref: object) -> int:
        self.calls.append("cuDriverGetVersion")
        version_ref._obj.value = 12040
        return 0

    def cuDeviceGetName(self, buf: object, length: int, device: c.c_int) -> int:
        self.calls.append("cuDeviceGetName")
        buf.value = b"Mock CUDA GPU"
        return 0

    def cuCtxCreate_v2(self, ctx_ref: object, flags: int, device: c.c_int) -> int:
        self.calls.append("cuCtxCreate_v2")
        ctx_ref._obj.value = 0xCAFE
        return 0

    def cuModuleLoadData(self, mod_ref: object, image: c.c_char_p) -> int:
        self.calls.append("cuModuleLoadData")
        assert image.value is not None
        mod_ref._obj.value = 0xBEEF
        return 0

    def cuModuleGetFunction(
        self, fn_ref: object, module: c.c_void_p, name: bytes
    ) -> int:
        self.calls.append("cuModuleGetFunction")
        assert name == b"dense_relu"
        fn_ref._obj.value = 0xDEAD
        return 0

    def cuMemAlloc_v2(self, ptr_ref: object, size: c.c_size_t) -> int:
        self.calls.append("cuMemAlloc_v2")
        ptr = self.next_ptr
        self.next_ptr += 0x1000
        ptr_ref._obj.value = ptr
        self.allocated.append(ptr)
        return 0

    def cuMemcpyHtoD_v2(self, dst: c.c_uint64, src: object, size: c.c_size_t) -> int:
        self.calls.append("cuMemcpyHtoD_v2")
        return 0

    def cuLaunchKernel(
        self,
        fn: c.c_void_p,
        gx: int,
        gy: int,
        gz: int,
        bx: int,
        by: int,
        bz: int,
        shared_mem: int,
        stream: object,
        params: object,
        extra: object,
    ) -> int:
        self.calls.append("cuLaunchKernel")
        self.launch_block_dims = (bx, by, bz)
        return 700 if self.fail_launch else 0

    def cuCtxSynchronize(self) -> int:
        self.calls.append("cuCtxSynchronize")
        return 0

    def cuMemcpyDtoH_v2(self, dst: object, src: c.c_uint64, size: c.c_size_t) -> int:
        self.calls.append("cuMemcpyDtoH_v2")
        for idx, val in enumerate(self.expected_output):
            dst[idx] = val
        return 0

    def cuMemFree_v2(self, ptr: c.c_uint64) -> int:
        self.calls.append("cuMemFree_v2")
        self.freed.append(int(ptr.value))
        return 0

    def cuModuleUnload(self, module: c.c_void_p) -> int:
        self.calls.append("cuModuleUnload")
        return 0

    def cuCtxDestroy_v2(self, ctx: c.c_void_p) -> int:
        self.calls.append("cuCtxDestroy_v2")
        return 0


class SmokeCudaTests(unittest.TestCase):
    def test_smoke_cuda_cleanup_and_ptx_contract(self) -> None:
        smoke = _load_smoke_module()

        # Contrato de PTX: terminador nulo, indexação por %tid.x, sem ramos divergentes ROW0..ROW2
        self.assertTrue(
            smoke.PTX.endswith(b"\x00"), "PTX deve terminar com byte nulo \\0"
        )
        self.assertIn(b"%tid.x", smoke.PTX)
        for label in (b"ROW0:", b"ROW1:", b"ROW2:"):
            self.assertNotIn(label, smoke.PTX)

        # Lista completa de candidatos libcuda (incluindo WSL2)
        self.assertIn("/usr/lib/wsl/lib/libcuda.so.1", smoke.LIBCUDA_CANDIDATES)
        self.assertEqual(smoke.BLOCK_DIM_X % 32, 0)

        driver = FakeCudaDriver()
        stdout = io.StringIO()
        with (
            mock.patch.object(c, "CDLL", return_value=driver),
            contextlib.redirect_stdout(stdout),
        ):
            rc = smoke.main()

        self.assertEqual(rc, 0)
        payload = json.loads(stdout.getvalue())
        self.assertEqual(payload["status"], "PASS")
        self.assertEqual(payload["block_dim_x"], 32)
        self.assertEqual(driver.launch_block_dims, (32, 1, 1))

        # Todos os buffers alocados devem ser liberados e na ordem correta antes de unload/destroy
        self.assertEqual(set(driver.freed), set(driver.allocated))
        self.assertEqual(len(driver.freed), len(driver.allocated))

        free_indices = [
            i for i, name in enumerate(driver.calls) if name == "cuMemFree_v2"
        ]
        unload_idx = driver.calls.index("cuModuleUnload")
        destroy_idx = driver.calls.index("cuCtxDestroy_v2")
        self.assertTrue(free_indices, "cuMemFree_v2 deve ser chamado no finally")
        self.assertLess(max(free_indices), unload_idx)
        self.assertLess(unload_idx, destroy_idx)

    def test_smoke_cuda_cleanup_runs_on_kernel_failure(self) -> None:
        smoke = _load_smoke_module()
        driver = FakeCudaDriver(fail_launch=True)

        with (
            mock.patch.object(c, "CDLL", return_value=driver),
            self.assertRaisesRegex(RuntimeError, "cuLaunchKernel"),
        ):
            smoke.main()

        self.assertEqual(set(driver.freed), set(driver.allocated))
        free_indices = [
            i for i, name in enumerate(driver.calls) if name == "cuMemFree_v2"
        ]
        unload_idx = driver.calls.index("cuModuleUnload")
        destroy_idx = driver.calls.index("cuCtxDestroy_v2")
        self.assertLess(max(free_indices), unload_idx)
        self.assertLess(unload_idx, destroy_idx)

    def test_smoke_cuda_skips_when_libcuda_missing(self) -> None:
        smoke = _load_smoke_module()
        stdout = io.StringIO()
        with (
            mock.patch.object(c, "CDLL", side_effect=OSError("not found")),
            contextlib.redirect_stdout(stdout),
        ):
            rc = smoke.main()

        self.assertEqual(rc, 0)
        payload = json.loads(stdout.getvalue())
        self.assertEqual(payload["status"], "SKIP")


if __name__ == "__main__":
    unittest.main()
