#include "kernel.h"
#include <math.h>

static inline float stable_silu(float g) {
    if (g >= 0.0f) {
        return g / (1.0f + expf(-g));
    }
    float eg = expf(g);
    return (g * eg) / (1.0f + eg);
}

static double dot_q4_ref(const float *restrict x, const q4_block32_t *restrict row, size_t nblocks) {
    double acc = 0.0;
    for (size_t blk = 0; blk < nblocks; ++blk) {
        double scale = (double)row[blk].scale;
        double zero = (double)row[blk].zero;
        const uint8_t *qs = row[blk].qs;
        const float *xb = x + blk * Q4_BLOCK_SIZE;
        for (size_t i = 0; i < Q4_BLOCK_SIZE / 2; ++i) {
            uint8_t byte = qs[i];
            double q0 = (double)(byte & 0x0Fu);
            double q1 = (double)(byte >> 4);
            acc += (double)xb[2 * i] * ((q0 - zero) * scale);
            acc += (double)xb[2 * i + 1] * ((q1 - zero) * scale);
        }
    }
    return acc;
}

void q4_swiglu_gemm_ref(
    const float *restrict X,
    const q4_block32_t *restrict W_gate,
    const q4_block32_t *restrict W_up,
    float *restrict Y,
    size_t B,
    size_t N,
    size_t K
) {
    const size_t nblocks = K / Q4_BLOCK_SIZE;
    for (size_t b = 0; b < B; ++b) {
        const float *xb = X + b * K;
        float *yb = Y + b * N;
        for (size_t n = 0; n < N; ++n) {
            const q4_block32_t *wg = W_gate + n * nblocks;
            const q4_block32_t *wu = W_up + n * nblocks;
            float g = (float)dot_q4_ref(xb, wg, nblocks);
            float u = (float)dot_q4_ref(xb, wu, nblocks);
            yb[n] = stable_silu(g) * u;
        }
    }
}
