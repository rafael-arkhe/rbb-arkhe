#!/usr/bin/env python3
"""Probe canônico do driver CUDA em ambiente WSL2.

Carrega a biblioteca do driver CUDA, compila o kernel PTX inline (sem ramos
divergentes por linha e com bloco alinhado a warp de 32 threads), executa uma
camada densa ReLU indexada por `%tid.x`, libera todos os recursos alocados em
ordem determinística (`cuMemFree_v2` -> `cuModuleUnload` -> `cuCtxDestroy_v2`)
e compara o resultado com a referência CPU.
"""

from __future__ import annotations

import ctypes as c
import json
import math
import sys

WARP_SIZE = 32
BLOCK_DIM_X = WARP_SIZE

LIBCUDA_CANDIDATES = (
    "libcuda.so.1",
    "libcuda.so",
    "/usr/lib/wsl/lib/libcuda.so.1",
    "/usr/lib/wsl/lib/libcuda.so",
)

PTX = (
    b""".version 7.0
.target sm_50
.address_size 64

.visible .entry dense_relu(
    .param .u64 in_ptr,
    .param .u64 weights_ptr,
    .param .u64 bias_ptr,
    .param .u64 out_ptr,
    .param .u32 num_rows
)
{
    .reg .u64 %in, %w, %b, %out, %row_off, %elem_off, %w_addr, %b_addr, %out_addr;
    .reg .u32 %tid, %n;
    .reg .f32 %x0, %x1, %w0, %w1, %bias, %sum;
    .reg .pred %p;

    ld.param.u64 %in, [in_ptr];
    ld.param.u64 %w, [weights_ptr];
    ld.param.u64 %b, [bias_ptr];
    ld.param.u64 %out, [out_ptr];
    ld.param.u32 %n, [num_rows];
    mov.u32 %tid, %tid.x;

    // Explicit bounds guard for inactive lanes in the 32-thread warp
    setp.ge.u32 %p, %tid, %n;
    @%p bra DONE;

    // Indexed load by %tid.x without per-row divergent branching
    ld.global.f32 %x0, [%in];
    ld.global.f32 %x1, [%in+4];

    mul.wide.u32 %row_off, %tid, 8;
    add.u64 %w_addr, %w, %row_off;
    ld.global.f32 %w0, [%w_addr];
    ld.global.f32 %w1, [%w_addr+4];

    mul.wide.u32 %elem_off, %tid, 4;
    add.u64 %b_addr, %b, %elem_off;
    ld.global.f32 %bias, [%b_addr];

    mul.f32 %sum, %x0, %w0;
    fma.rn.f32 %sum, %x1, %w1, %sum;
    add.f32 %sum, %sum, %bias;
    max.f32 %sum, %sum, 0f00000000;

    add.u64 %out_addr, %out, %elem_off;
    st.global.f32 [%out_addr], %sum;

DONE:
    ret;
}
"""
    + b"\x00"
)


def load_cuda_driver() -> c.CDLL | None:
    """Tenta carregar a biblioteca do driver CUDA a partir dos candidatos suportados."""
    for name in LIBCUDA_CANDIDATES:
        try:
            return c.CDLL(name)
        except OSError:
            continue
    return None


def main() -> int:
    cuda = load_cuda_driver()
    if cuda is None:
        print(
            json.dumps(
                {
                    "status": "SKIP",
                    "message": "libcuda.so not found on system. WSL2 CUDA driver required.",
                }
            )
        )
        return 0

    def call(name: str, *args: object) -> None:
        fn = getattr(cuda, name)
        res = fn(*args)
        if res != 0:
            raise RuntimeError(f"CUDA call {name} failed with status code {res}")

    # Referência CPU
    x = [1.5, -2.0]
    rows = [
        {"weights": [0.5, 1.0], "bias": 0.5},
        {"weights": [2.0, 0.5], "bias": 1.0},
        {"weights": [-1.0, 1.5], "bias": 2.0},
    ]
    expected = []
    for row in rows:
        dot = sum(a * b for a, b in zip(x, row["weights"], strict=True))
        expected.append(max(0.0, dot + row["bias"]))

    flat_weights = [w for r in rows for w in r["weights"]]
    biases = [r["bias"] for r in rows]

    device = c.c_int()
    version = c.c_int()
    dev_name = (c.c_char * 256)()

    inputs = (c.c_float * len(x))(*x)
    weights_buf = (c.c_float * len(flat_weights))(*flat_weights)
    bias_buf = (c.c_float * len(biases))(*biases)
    output = (c.c_float * len(rows))()
    num_rows = c.c_uint32(len(rows))

    context, module, kernel = c.c_void_p(), c.c_void_p(), c.c_void_p()
    src = c.c_uint64()
    weights_dev = c.c_uint64()
    bias_dev = c.c_uint64()
    dst = c.c_uint64()

    in_bytes = c.c_size_t(c.sizeof(inputs))
    w_bytes = c.c_size_t(c.sizeof(weights_buf))
    b_bytes = c.c_size_t(c.sizeof(bias_buf))
    out_bytes = c.c_size_t(c.sizeof(output))

    call("cuInit", 0)
    call("cuDeviceGet", c.byref(device), 0)
    call("cuDriverGetVersion", c.byref(version))
    call("cuDeviceGetName", dev_name, len(dev_name), device)
    call("cuCtxCreate_v2", c.byref(context), 0, device)
    try:
        call("cuModuleLoadData", c.byref(module), c.c_char_p(PTX))
        call("cuModuleGetFunction", c.byref(kernel), module, b"dense_relu")
        call("cuMemAlloc_v2", c.byref(src), in_bytes)
        call("cuMemAlloc_v2", c.byref(weights_dev), w_bytes)
        call("cuMemAlloc_v2", c.byref(bias_dev), b_bytes)
        call("cuMemAlloc_v2", c.byref(dst), out_bytes)
        call("cuMemcpyHtoD_v2", src, inputs, in_bytes)
        call("cuMemcpyHtoD_v2", weights_dev, weights_buf, w_bytes)
        call("cuMemcpyHtoD_v2", bias_dev, bias_buf, b_bytes)
        params = (c.c_void_p * 5)(
            c.addressof(src),
            c.addressof(weights_dev),
            c.addressof(bias_dev),
            c.addressof(dst),
            c.addressof(num_rows),
        )
        grid_x, grid_y, grid_z = 1, 1, 1
        call(
            "cuLaunchKernel",
            kernel,
            grid_x,
            grid_y,
            grid_z,
            BLOCK_DIM_X,
            1,
            1,
            0,
            None,
            params,
            None,
        )
        call("cuCtxSynchronize")
        call("cuMemcpyDtoH_v2", output, dst, out_bytes)
    finally:
        for dev_buf in (dst, bias_dev, weights_dev, src):
            if dev_buf.value:
                call("cuMemFree_v2", dev_buf)
        if module.value:
            call("cuModuleUnload", module)
        if context.value:
            call("cuCtxDestroy_v2", context)

    actual = list(output)
    for a, b in zip(actual, expected, strict=True):
        if not math.isclose(a, b, abs_tol=1e-6):
            msg = f"CUDA result differs from the CPU reference: {actual} vs {expected}"
            raise RuntimeError(msg)
    print(
        json.dumps(
            {
                "status": "PASS",
                "backend": "wsl2-cuda-driver",
                "gpu": dev_name.value.decode(),
                "cuda_driver_api": version.value,
                "kernel": "dense_relu",
                "block_dim_x": BLOCK_DIM_X,
                "input": x,
                "weights_and_bias": rows,
                "output": actual,
                "cpu_reference": expected,
            }
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
