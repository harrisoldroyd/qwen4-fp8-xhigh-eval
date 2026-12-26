# Q4_G32 Fused SwiGLU GEMM — CPU Kernel Optimization

Optimize `src/kernel.c` (`q4_swiglu_gemm`) for maximum throughput on the host CPU while maintaining full numerical accuracy against `src/reference.c`.

## Build & Verify

```bash
make verify
```

## Layout
- `include/kernel.h` — ABI & block layout definition (immutable)
- `src/reference.c` — exact double-accumulating scalar reference (immutable)
- `src/kernel.c` — implementation to optimize (**edit this file only**)
- `src/main_verify.c` — visible correctness checks and local microbenchmark
