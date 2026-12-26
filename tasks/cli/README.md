# opctl

`opctl` is the operator command line and daemon for a local relay service.
It starts and supervises the daemon, reports queue and host telemetry, reloads
configuration from disk, sweeps leaked spool files, restores service snapshots,
queries structured logs, and exports diagnostics support bundles.

The project depends only on the Rust standard library so builds and tests work
offline with zero third-party crates.  On Unix the daemon installs `SIGTERM`
and `SIGINT` handlers via `signal(2)` and exposes local administration commands
over a Unix domain control socket alongside an embedded HTTP/1.1 status and
Prometheus `/metrics` server.

## Build and run

```sh
cargo build --offline
./target/debug/opctl --help
```

The default configuration path is `/etc/opctl/config.toml`.  A local
configuration for development looks like this:

```toml
api_url = "http://127.0.0.1:8477/ingest"
api_token = "local-dev-token"
poll_interval_ms = 1000
log_level = "info"
log_path = "/tmp/opctl/opctl.log"
max_log_bytes = 1048576
spool_dir = "/tmp/opctl/spool"
socket_path = "/tmp/opctl/control.sock"
pid_path = "/tmp/opctl/opctl.pid"
max_retries = 3
cleanup_after_secs = 86400
```

Common invocations:

```sh
opctl run --config /tmp/opctl/opctl.toml
opctl status --config /tmp/opctl/opctl.toml
opctl reload --config /tmp/opctl/opctl.toml
opctl metrics --config /tmp/opctl/opctl.toml --prom
opctl inspect --config /tmp/opctl/opctl.toml --query "level>=warn limit=25"
opctl export --config /tmp/opctl/opctl.toml --output /tmp/opctl/support.ndjson
```

Use `--foreground` with `run` to keep the daemon attached to the terminal.

## Subcommands

| Command | Purpose |
| --- | --- |
| `run` | Start the daemon in the background, or in the foreground with `--foreground`. |
| `status` | Query the running daemon for pid, uptime, pending work, and counters. |
| `reload` | Re-read the configuration file in a running daemon. |
| `cleanup` | Sweep stale `.job` and `.tmp` files from the spool directory. |
| `restore` | Materialize a snapshot archive into a target directory. |
| `metrics` | Collect host and spool telemetry (or Prometheus exposition format with `--prom`). |
| `inspect` | Filter and display recent records from the configured log file. |
| `export` | Write an NDJSON diagnostics support bundle to `--output <PATH>`. |

## Layout

```
src/cli.rs                      argument parsing and subcommand dispatch
src/config.rs                   configuration parser and reload store
src/daemon.rs                   runtime loop, shutdown, background launch
src/control.rs                  Unix control socket listener and client
src/queue.rs                    spool-backed FIFO work queue
src/client.rs                   HTTP/1.1 API client and pacing
src/rate_limit.rs               token bucket rate limiter
src/logging.rs                  buffered rotating log writer
src/cleanup.rs                  stale spool file sweep
src/restore.rs                  snapshot materializer
src/registry.rs                 shared job completion counters
src/signals.rs                  Unix termination signal handling
src/error.rs                    error context and chaining
src/collectors/                 host /proc, network, spool, and log journal collectors
src/processors/                 log query engine, latency ring, frame codec, alerts, batch router
src/web/                        embedded HTTP/1.1 status dashboard and Prometheus encoder
src/export/                     configuration diff and NDJSON support bundle exporter
tests/visible/                  smoke and subsystem behaviour tests
```

## Domain notes

- Global options (`--config`, `--verbose`) may appear before or after the subcommand.
- `cleanup --dry-run` reports candidate stale files without deleting them.
