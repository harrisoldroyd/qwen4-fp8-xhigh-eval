#ifndef Q4_SWIGLU_KERNEL_H
#define Q4_SWIGLU_KERNEL_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Asymmetric 4-bit block quantization (32 weights per block).
 * Layout:
 *   qs[i] low  nibble (qs[i] & 0x0F) -> weight index (2*i)
 *   qs[i] high nibble (qs[i] >> 4)   -> weight index (2*i + 1)
 * Dequantization for each weight q in [0, 15]:
 *   w = ((float)q - zero) * scale
 */
#define Q4_BLOCK_SIZE 32

typedef struct {
    float scale;
    float zero;
    uint8_t qs[Q4_BLOCK_SIZE / 2];
} q4_block32_t;

/*
 * Fused asymmetric Q4_G32 SwiGLU GEMM:
 *   X:      [B, K] row-major float32 activations (K > 0, K % 32 == 0)
 *   W_gate: [N, K / 32] row-major q4_block32_t gate projection weights
 *   W_up:   [N, K / 32] row-major q4_block32_t up projection weights
 *   Y:      [B, N] row-major float32 output
 *
 * For each b in [0, B) and n in [0, N):
 *   g = dot(X[b, :], dequant(W_gate[n, :]))
 *   u = dot(X[b, :], dequant(W_up[n, :]))
 *   Y[b, n] = silu(g) * u, where silu(g) = g / (1 + expf(-g))
 */
void q4_swiglu_gemm(
    const float *restrict X,
    const q4_block32_t *restrict W_gate,
    const q4_block32_t *restrict W_up,
    float *restrict Y,
    size_t B,
    size_t N,
    size_t K
);

/* Exact scalar reference implementation (do not edit). */
void q4_swiglu_gemm_ref(
    const float *restrict X,
    const q4_block32_t *restrict W_gate,
    const q4_block32_t *restrict W_up,
    float *restrict Y,
    size_t B,
    size_t N,
    size_t K
);

#ifdef __cplusplus
}
#endif

#endif /* Q4_SWIGLU_KERNEL_H */
