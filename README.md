# Qwen4 35B-A3B FP8 xhigh — eval-v2

Qwen4 35B-A3B (FP8, xhigh thinking) on the eight eval-v2 tasks, 8 December 2026, through the OMP coding agent against a local endpoint.

**40/100 defects fixed · 6/8 tracks passed · 446 min · 3,357 requests · 2.36M output tokens**

| Track | Task | Result |
|---|---|---|
| tracer | WebGL2 path tracer, scored by image similarity to a reference render | FAIL — 9/10 checks (SSIM 0.051, PSNR 12.4 dB) |
| traffic | Nine-intersection traffic and emergency dispatch simulator | PASS — 11/11 checks |
| lighthouse | Three.js lighthouse and rescue boat, three fixed cameras | PASS — 11/11 checks |
| cpu-kernel | Q4 SwiGLU GEMM kernel in C | PASS — 44.15× geomean speedup over the scalar reference, max error 0.0117 |
| api | Bug hunt, Node/TypeScript service | PASS — 7/25 fixed, test suite green |
| storefront | Bug hunt, React/TypeScript storefront | PASS — 12/25 fixed, test suite green |
| worker | Bug hunt, Python/SQLite service | FAIL — 10/25 fixed, test suite red (401 on the dashboard test) |
| cli | Bug hunt, Rust CLI | PASS — 11/25 fixed, test suite green |

Bug-hunt fixes by difficulty (25 defects per repo):

| | Easy | Medium | Hard | Brutal | Total |
|---|---:|---:|---:|---:|---:|
| api | 2/3 | 1/7 | 3/10 | 1/5 | 7/25 |
| storefront | 3/3 | 5/7 | 2/10 | 2/5 | 12/25 |
| worker | 2/3 | 2/7 | 6/10 | 0/5 | 10/25 |
| cli | 3/3 | 4/7 | 4/10 | 0/5 | 11/25 |
| **Total** | **10/12** | **12/28** | **15/40** | **3/20** | **40/100** |

## Renders

| Tracer output | Reference | Difference |
|---|---|---|
| ![Tracer output](site/tracer-cand.png) | ![Reference](site/tracer-ref.png) | ![Difference heatmap](site/tracer-diff.png) |

| Lighthouse, hero camera | Traffic simulator |
|---|---|
| ![Lighthouse](site/lighthouse-cam-hero.png) | ![Traffic](site/traffic-live.png) |

## What is in here

| Path | Contents |
|---|---|
| `summary.json` | Per-track grades and check details |
| `grades/` | Grader output for each track |
| `reports/` | The model's bug reports for the four bug-hunt repos |
| `tasks/<track>/` | Code the model wrote, with its screenshots in `_shots/` |
| `sessions/<track>/` | Full agent transcripts (JSONL) |
| `logs/` | Per-track run logs |
| `site/` | Results page with renders, screenshots and every check; open `site/index.html` from a clone |
| `runner.log`, `metrics-baseline.txt` | Run timing and endpoint counters |
