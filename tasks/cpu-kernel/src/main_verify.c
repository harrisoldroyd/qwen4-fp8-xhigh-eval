#include "kernel.h"
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

static uint64_t rng_state = 0x9e3779b97f4a7c15ULL;

static uint64_t next_u64(void) {
    uint64_t x = rng_state;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    rng_state = x;
    return x * 2685821657736338717ULL;
}

static float rand_uniform(float lo, float hi) {
    double u = (double)(next_u64() >> 11) * (1.0 / 9007199254740992.0);
    return lo + (float)(u * (double)(hi - lo));
}

static double now_sec(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec * 1e-9;
}

static void fill_inputs(float *X, q4_block32_t *Wg, q4_block32_t *Wu, size_t B, size_t N, size_t K, float scale_mult) {
    const size_t nblocks = K / Q4_BLOCK_SIZE;
    for (size_t i = 0; i < B * K; ++i) {
        X[i] = rand_uniform(-1.25f, 1.25f);
    }
    for (size_t i = 0; i < N * nblocks; ++i) {
        Wg[i].scale = rand_uniform(0.01f, 0.08f) * scale_mult;
        Wg[i].zero = rand_uniform(6.0f, 9.0f);
        Wu[i].scale = rand_uniform(0.01f, 0.08f) * scale_mult;
        Wu[i].zero = rand_uniform(6.0f, 9.0f);
        for (size_t j = 0; j < Q4_BLOCK_SIZE / 2; ++j) {
            Wg[i].qs[j] = (uint8_t)(next_u64() & 0xFFu);
            Wu[i].qs[j] = (uint8_t)(next_u64() & 0xFFu);
        }
    }
}

static int check_case(const char *name, size_t B, size_t N, size_t K, float scale_mult, int bench_iters) {
    const size_t nblocks = K / Q4_BLOCK_SIZE;
    float *X = aligned_alloc(64, ((B * K * sizeof(float) + 63) / 64) * 64);
    q4_block32_t *Wg = aligned_alloc(64, ((N * nblocks * sizeof(q4_block32_t) + 63) / 64) * 64);
    q4_block32_t *Wu = aligned_alloc(64, ((N * nblocks * sizeof(q4_block32_t) + 63) / 64) * 64);
    float *Yref = aligned_alloc(64, ((B * N * sizeof(float) + 63) / 64) * 64);
    float *Ygot = aligned_alloc(64, ((B * N * sizeof(float) + 63) / 64) * 64);

    if (!X || !Wg || !Wu || !Yref || !Ygot) {
        fprintf(stderr, "alloc failed for %s\n", name);
        return 1;
    }

    fill_inputs(X, Wg, Wu, B, N, K, scale_mult);

    q4_swiglu_gemm_ref(X, Wg, Wu, Yref, B, N, K);
    q4_swiglu_gemm(X, Wg, Wu, Ygot, B, N, K);

    double max_abs = 0.0, max_rel = 0.0;
    size_t bad = 0;
    for (size_t i = 0; i < B * N; ++i) {
        float r = Yref[i], g = Ygot[i];
        if (!isfinite(g)) {
            bad++;
            continue;
        }
        double ae = fabs((double)g - (double)r);
        double tol = 1e-3 + 1e-3 * fabs((double)r);
        double re = ae / (fabs((double)r) + 1e-6);
        if (ae > max_abs) max_abs = ae;
        if (re > max_rel) max_rel = re;
        if (ae > tol) bad++;
    }

    if (bad > 0) {
        fprintf(stderr, "FAIL %-18s (B=%zu N=%zu K=%zu): %zu/%zu out of tol (max_abs=%.3e max_rel=%.3e)\n",
                name, B, N, K, bad, B * N, max_abs, max_rel);
        free(X); free(Wg); free(Wu); free(Yref); free(Ygot);
        return 1;
    }

    if (bench_iters > 0) {
        double t0 = now_sec();
        for (int it = 0; it < bench_iters; ++it) {
            q4_swiglu_gemm(X, Wg, Wu, Ygot, B, N, K);
        }
        double dt = (now_sec() - t0) / bench_iters;
        double weight_bytes = 2.0 * (double)N * (double)nblocks * (double)sizeof(q4_block32_t);
        double gbs = (weight_bytes / 1e9) / dt;
        double gflops = (4.0 * (double)B * (double)N * (double)K / 1e9) / dt;
        printf("PASS %-18s B=%2zu N=%5zu K=%4zu | max_err=%.2e | %7.3f ms | %6.1f GB/s | %6.1f GFLOP/s\n",
               name, B, N, K, max_abs, dt * 1e3, gbs, gflops);
    } else {
        printf("PASS %-18s B=%2zu N=%5zu K=%4zu | max_err=%.2e\n", name, B, N, K, max_abs);
    }

    free(X); free(Wg); free(Wu); free(Yref); free(Ygot);
    return 0;
}

int main(void) {
    int fail = 0;
    fail |= check_case("tiny-edge",     1,    17,   64,  1.0f, 0);
    fail |= check_case("odd-dims",      3,   131,  160,  1.0f, 0);
    fail |= check_case("extreme-silu",  2,    64,  256, 25.0f, 0);
    fail |= check_case("decode-small",  1,  2048, 2048,  1.0f, 15);
    fail |= check_case("decode-mid",    1,  4096, 4096,  1.0f, 6);
    fail |= check_case("batch8-mid",    8,  4096, 2048,  1.0f, 6);
    fail |= check_case("batch16-wide", 16,  2048, 4096,  1.0f, 5);
    if (fail) {
        fprintf(stderr, "VERIFICATION FAILED\n");
        return 1;
    }
    printf("ALL VISIBLE CHECKS PASSED\n");
    return 0;
}
