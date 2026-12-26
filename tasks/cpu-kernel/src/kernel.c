#include "kernel.h"
#include <math.h>
#include <omp.h>

#ifdef __AVX512F__
#include <immintrin.h>
#endif

static inline float stable_silu_f32(float g) {
    if (g >= 0.0f) {
        return g / (1.0f + expf(-g));
    }
    float eg = expf(g);
    return (g * eg) / (1.0f + eg);
}

#ifndef MAXB
#define MAXB 8
#endif

#ifdef __AVX512F__

/* 16 source bytes -> 32 nibble bytes [lo0,hi0,lo1,hi1,...] (verified). */
static inline void nib16(const uint8_t *in, __m128i *n0, __m128i *n1) {
    __m128i v = _mm_loadu_si128((const __m128i *)in);
    __m256i e = _mm256_cvtepu8_epi16(v);
    __m256i lo = _mm256_and_si256(e, _mm256_set1_epi16(0x0F));
    __m256i hi = _mm256_and_si256(_mm256_srli_epi16(e, 4), _mm256_set1_epi16(0x0F));
    __m256i p = _mm256_packus_epi16(lo, hi);
    p = _mm256_permute4x64_epi64(p, 0xD8);
    __m128i plo = _mm256_castsi256_si128(p);
    __m128i phi = _mm256_extracti128_si256(p, 1);
    *n0 = _mm_unpacklo_epi8(plo, phi);
    *n1 = _mm_unpackhi_epi8(plo, phi);
}

/* 16 nibble bytes -> 16 floats. */
static inline void n16f(__m128i n, __m512 *f) {
    __m256i i0 = _mm256_cvtepu8_epi32(n);
    __m256i i1 = _mm256_cvtepu8_epi32(_mm_srli_si128(n, 8));
    *f = _mm512_cvtepi32_ps(_mm512_inserti64x4(_mm512_castsi256_si512(i0), i1, 1));
}

/* Dequant + affine one block (16 qs bytes = 32 nibbles) into w[32]
 * (64B aligned): w[j] = (q_j - zero) * scale.  VBMI vector path. */
static inline void dequant_block(const q4_block32_t *restrict blk,
                                 float *restrict w) {
    __m128i a, b;
    nib16(blk->qs, &a, &b);
    __m512 f0, f1;
    n16f(a, &f0);
    n16f(b, &f1);
    __m512 s = _mm512_set1_ps(blk->scale);
    __m512 nn = _mm512_set1_ps(-(blk->zero * blk->scale));
    _mm512_store_ps(w,      _mm512_fmadd_ps(f0, s, nn));
    _mm512_store_ps(w + 16, _mm512_fmadd_ps(f1, s, nn));
}

/* B=1 dot: dequant per block, 2 FMA into 2 accumulators, x2 blocks. */
static float dot_row_fused(const float *restrict x,
                           const q4_block32_t *restrict row, size_t nb) {
    __m512 a0 = _mm512_setzero_ps(), a1 = _mm512_setzero_ps();
    __m512 a2 = _mm512_setzero_ps(), a3 = _mm512_setzero_ps();
    float w[32] __attribute__((aligned(64)));
    size_t blk = 0;
    for (; blk + 1 < nb; blk += 2) {
        dequant_block(&row[blk], w);
        const float *xb = x + blk * 32;
        __m512 x0 = _mm512_loadu_ps(xb);
        __m512 x1 = _mm512_loadu_ps(xb + 16);
        a0 = _mm512_fmadd_ps(x0, _mm512_load_ps(w), a0);
        a1 = _mm512_fmadd_ps(x1, _mm512_load_ps(w + 16), a1);
        dequant_block(&row[blk + 1], w);
        x0 = _mm512_loadu_ps(xb + 32);
        x1 = _mm512_loadu_ps(xb + 48);
        a2 = _mm512_fmadd_ps(x0, _mm512_load_ps(w), a2);
        a3 = _mm512_fmadd_ps(x1, _mm512_load_ps(w + 16), a3);
    }
    if (blk < nb) {
        dequant_block(&row[blk], w);
        const float *xb = x + blk * 32;
        a0 = _mm512_fmadd_ps(_mm512_loadu_ps(xb), _mm512_load_ps(w), a0);
        a1 = _mm512_fmadd_ps(_mm512_loadu_ps(xb + 16), _mm512_load_ps(w + 16), a1);
    }
    __m512 s = _mm512_add_ps(_mm512_add_ps(a0, a1), _mm512_add_ps(a2, a3));
    return _mm512_reduce_add_ps(s);
}

/* Batched dot for Bc rows: per weight block, dequant once, FMA against all
 * Bc X-rows.  out[b] = dot(X[b*xstride..], row).  Specialized per Bc so
 * accumulators stay in registers. */
#define DOT_CASE(Bc)                                                            \
    case Bc: {                                                                   \
        __m512 acc[Bc];                                                          \
        for (int _i = 0; _i < (Bc); ++_i) acc[_i] = _mm512_setzero_ps();         \
        float w[32] __attribute__((aligned(64)));                                \
        for (size_t blk = 0; blk < nb; ++blk) {                                  \
            dequant_block(&row[blk], w);                                         \
            __m512 w0 = _mm512_load_ps(w), w1 = _mm512_load_ps(w + 16);          \
            for (int _b = 0; _b < (Bc); ++_b) {                                  \
                const float *xb = X + (size_t)_b * xstride + blk * 32;           \
                acc[_b] = _mm512_fmadd_ps(_mm512_loadu_ps(xb), w0, acc[_b]);     \
                acc[_b] = _mm512_fmadd_ps(_mm512_loadu_ps(xb + 16), w1, acc[_b]);\
            }                                                                    \
        }                                                                        \
        for (int _b = 0; _b < (Bc); ++_b)                                        \
            out[_b] = _mm512_reduce_add_ps(acc[_b]);                             \
        break;                                                                   \
    }

static void dot_rows(const float *restrict X, size_t xstride,
                     const q4_block32_t *restrict row, size_t nb,
                     size_t Bc, float *restrict out) {
    switch (Bc) {
        DOT_CASE(1)
        DOT_CASE(2)
        DOT_CASE(3)
        DOT_CASE(4)
        DOT_CASE(5)
        DOT_CASE(6)
        DOT_CASE(7)
        DOT_CASE(8)
    }
}

#endif /* __AVX512F__ */

#ifndef __AVX512F__
static float dot_row_scalar(const float *restrict x,
                            const q4_block32_t *restrict row, size_t nb) {
    float acc = 0.0f;
    for (size_t blk = 0; blk < nb; ++blk) {
        float scale = row[blk].scale;
        float zero = row[blk].zero;
        const uint8_t *qs = row[blk].qs;
        const float *xb = x + blk * Q4_BLOCK_SIZE;
        for (int i = 0; i < Q4_BLOCK_SIZE / 2; ++i) {
            unsigned b = qs[i];
            float w0 = ((float)(b & 0x0Fu) - zero) * scale;
            float w1 = ((float)(b >> 4) - zero) * scale;
            acc += xb[2 * i] * w0 + xb[2 * i + 1] * w1;
        }
    }
    return acc;
}
#endif /* !__AVX512F__ */

void q4_swiglu_gemm(
    const float *restrict X,
    const q4_block32_t *restrict W_gate,
    const q4_block32_t *restrict W_up,
    float *restrict Y,
    size_t B,
    size_t N,
    size_t K
) {
    const size_t nb = K / Q4_BLOCK_SIZE;
#ifdef __AVX512F__
    if (B == 1) {
        #pragma omp parallel for schedule(static)
        for (long n = 0; n < (long)N; ++n) {
            const q4_block32_t *wg = W_gate + (size_t)n * nb;
            const q4_block32_t *wu = W_up + (size_t)n * nb;
            float g = dot_row_fused(X, wg, nb);
            float u = dot_row_fused(X, wu, nb);
            Y[n] = stable_silu_f32(g) * u;
        }
        return;
    }
    #pragma omp parallel
    {
        float gacc[MAXB], uacc[MAXB];
        size_t b0 = 0;
        while (b0 < B) {
            size_t bc = B - b0;
            if (bc > MAXB) bc = MAXB;
            const float *Xc = X + b0 * K;
            #pragma omp for schedule(static) nowait
            for (long n = 0; n < (long)N; ++n) {
                const q4_block32_t *wg = W_gate + (size_t)n * nb;
                const q4_block32_t *wu = W_up + (size_t)n * nb;
                dot_rows(Xc, K, wg, nb, bc, gacc);
                dot_rows(Xc, K, wu, nb, bc, uacc);
                for (size_t b = 0; b < bc; ++b)
                    Y[(b0 + b) * N + n] = stable_silu_f32(gacc[b]) * uacc[b];
            }
            b0 += bc;
        }
    }
#else
    for (size_t b = 0; b < B; ++b) {
        const float *xb = X + b * K;
        for (size_t n = 0; n < N; ++n) {
            float g = dot_row_scalar(xb, W_gate + n * nb, nb);
            float u = dot_row_scalar(xb, W_up + n * nb, nb);
            Y[b * N + n] = stable_silu_f32(g) * u;
        }
    }
#endif
}
