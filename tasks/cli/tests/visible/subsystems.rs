use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::thread;
use std::time::{Duration, SystemTime};

use crate::support::{self, TempDir};
use opctl::cli::{parse_args, Command};
use opctl::collectors::journal_tail::{CursorState, JournalTailer};
use opctl::collectors::net_stats::{parse_net_dev, parse_proc_net_tcp};
use opctl::collectors::proc_metrics::{
    parse_proc_diskstats, parse_proc_loadavg, parse_proc_meminfo, parse_proc_stat,
    parse_proc_status,
};
use opctl::collectors::spool_stats::SpoolScanner;
use opctl::collectors::collect_host_snapshot;
use opctl::export::{
    diff_config_text, redact_secrets, render_unified_diff, BundleOptions, DiffKind,
    SupportBundleBuilder,
};
use opctl::logging::{Level, Logger};
use opctl::processors::alert_rules::{parse_rules, AlertEvaluator, AlertState, Severity};
use opctl::processors::batch_router::{BackoffPolicy, BatchRouter, PriorityLane};
use opctl::processors::frame_codec::{
    crc32_ieee, Frame, FrameDecoder, FrameEncoder, FLAG_BATCH,
};
use opctl::processors::log_filter::{
    format_excerpt, parse_log_line, read_tail_window, LogFilter, LogQuery,
};
use opctl::processors::ring_metrics::{MetricsRegistry, RingHistogram};
use opctl::queue::JobQueue;
use opctl::web::prom_format::{render_daemon_metrics, MetricType, PromEncoder};
use opctl::web::status_server::{parse_http_request, route_request, StatusServer, StatusView};

#[test]
fn proc_metrics_parsers_handle_linux_fixtures() {
    let stat_sample = "\
cpu  1000 100 500 8000 200 50 50 100 0 0
cpu0 500 50 250 4000 100 25 25 50 0 0
cpu1 500 50 250 4000 100 25 25 50 0 0
ctxt 123456
processes 987
";
    let first = parse_proc_stat(stat_sample);
    assert_eq!(first.per_core.len(), 2);
    assert_eq!(first.context_switches, 123456);
    assert_eq!(first.processes_created, 987);

    let stat_later = "cpu  1200 100 600 8700 200 50 50 100 0 0\n";
    let second = parse_proc_stat(stat_later);
    let util = second.aggregate.utilization_since(&first.aggregate);
    assert!((util.busy_ratio - 0.30).abs() < 1e-6);

    let mem_sample = "\
MemTotal:       16384000 kB
MemFree:         2000000 kB
MemAvailable:    8192000 kB
Buffers:          500000 kB
Cached:          4000000 kB
SwapTotal:       2048000 kB
SwapFree:        1024000 kB
";
    let mem = parse_proc_meminfo(mem_sample);
    assert_eq!(mem.used_kb(), 8_192_000);
    assert!((mem.used_ratio() - 0.5).abs() < 1e-6);
    assert_eq!(mem.swap_used_kb(), 1_024_000);

    let load = parse_proc_loadavg("0.42 0.35 0.28 2/314 9999\n").expect("parse loadavg");
    assert!((load.one - 0.42).abs() < 1e-6);
    assert_eq!(load.running_tasks, 2);
    assert_eq!(load.total_tasks, 314);

    let disk_sample = "\
   7       0 loop0 10 0 20 5 0 0 0 0 0 5 5
   8       0 sda 120 5 4096 80 60 2 2048 40 1 120 120
";
    let disks = parse_proc_diskstats(disk_sample);
    assert_eq!(disks.len(), 1);
    assert_eq!(disks[0].device, "sda");
    assert_eq!(disks[0].bytes_read(), 4096 * 512);

    let status_sample = "Name:\topctl\nVmSize:\t  12340 kB\nVmRSS:\t   4096 kB\nThreads:\t4\n";
    let proc_mem = parse_proc_status(status_sample);
    assert_eq!(proc_mem.vm_rss_kb, 4096);
    assert_eq!(proc_mem.threads, 4);
}

#[test]
fn net_stats_parsers_decode_dev_and_tcp_tables() {
    let dev_sample = "\
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:   10000     100    0    0    0     0          0         0    10000     100    0    0    0     0       0          0
  eth0:  500000     400    2    1    0     0          0         0   250000     200    0    3    0     0       0          0
";
    let ifaces = parse_net_dev(dev_sample);
    assert_eq!(ifaces.len(), 2);
    let eth0 = &ifaces["eth0"];
    assert_eq!(eth0.rx_bytes, 500_000);
    assert_eq!(eth0.tx_bytes, 250_000);
    assert_eq!(eth0.total_errors(), 6);

    let tcp_sample = "\
  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 100
   1: 0100007F:1F90 0100007F:C123 01 00000000:00000000 00:00000000 00000000     0        0 101
   2: 0100007F:1F90 0100007F:C124 06 00000000:00000000 00:00000000 00000000     0        0 102
";
    let tcp = parse_proc_net_tcp(tcp_sample);
    assert_eq!(tcp.listen, 1);
    assert_eq!(tcp.established, 1);
    assert_eq!(tcp.time_wait, 1);
    assert_eq!(tcp.total(), 3);
}

#[test]
fn spool_scanner_computes_counts_bytes_and_age_buckets() {
    let dir = TempDir::new("visible-spool-stats");
    let spool = dir.join("spool");
    let queue = JobQueue::open(&spool).expect("open queue");
    queue.enqueue("{\"id\":1}").expect("enqueue 1");
    queue.enqueue("{\"id\":2}").expect("enqueue 2");
    fs::write(spool.join("leftover.tmp"), b"temp").expect("write orphan tmp");

    let future = SystemTime::now() + Duration::from_secs(45);
    let snap = SpoolScanner::scan(&spool, future).expect("scan spool");
    assert_eq!(snap.pending.count, 2);
    assert_eq!(snap.pending.age_buckets.under_60s, 2);
    assert_eq!(snap.orphan_tmp_count, 1);
    assert!(snap.backlog_pressure(10, 100) > 0.0);
}

#[test]
fn journal_tailer_reads_appended_lines_and_persists_cursor() {
    let dir = TempDir::new("visible-tail");
    let log_path = dir.join("service.log");
    let cursor_path = dir.join("service.cursor");

    fs::write(
        &log_path,
        "1700000001 INFO  pid=10 boot ok\n1700000002 WARN  pid=10 slow disk\n",
    )
    .expect("write log");

    let mut tailer = JournalTailer::open(&log_path);
    let batch1 = tailer.poll_lines().expect("poll batch 1");
    assert_eq!(batch1.lines.len(), 2);
    assert!(batch1.lines[0].contains("boot ok"));
    tailer.save_cursor(&cursor_path).expect("save cursor");

    let mut file = fs::OpenOptions::new()
        .append(true)
        .open(&log_path)
        .expect("reopen log");
    writeln!(file, "1700000003 ERROR pid=10 timeout=500ms").expect("append line");

    let loaded = CursorState::load(&cursor_path).expect("load cursor");
    let mut resumed = JournalTailer::from_cursor(loaded);
    let records = resumed.poll_records().expect("poll records");
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].level, Level::Error);
    assert_eq!(records[0].fields.get("timeout").map(String::as_str), Some("500ms"));
}

#[test]
fn log_filter_queries_and_formats_ascii_excerpts() {
    let dir = TempDir::new("visible-log-filter");
    let log_path = dir.join("filter.log");
    let logger = Logger::open(&log_path, Level::Debug, 65_536).expect("open logger");
    logger.info("daemon ready run=r1");
    logger.warn("retry scheduled run=r1 attempt=2");
    logger.error("upstream timeout run=r1 host=api1");
    logger.flush().expect("flush");

    let raw = read_tail_window(&log_path, 4096).expect("read window");
    let query = LogQuery::parse_expr("level>=warn field:run=r1 limit=10").expect("parse query");
    let filter = LogFilter::new(query);
    let matched = filter.parse_and_filter(&raw);
    assert_eq!(matched.len(), 2);
    assert_eq!(LogFilter::summarize(&matched).error, 1);

    let excerpt = format_excerpt(&matched, 120, 512);
    assert!(excerpt.contains("upstream timeout"));
    assert!(parse_log_line("not a log").is_none());
}

#[test]
fn ring_metrics_computes_sliding_window_percentiles() {
    let mut ring = RingHistogram::new(5);
    for v in [10.0, 20.0, 30.0, 40.0, 50.0] {
        ring.record(v);
    }
    let snap = ring.snapshot();
    assert_eq!(snap.count, 5);
    assert_eq!(snap.window_len, 5);
    assert!((snap.p50_ms - 30.0).abs() < 1e-6);
    assert!((snap.mean_ms - 30.0).abs() < 1e-6);

    // Overwrite oldest sample (10.0) with 100.0
    ring.record(100.0);
    let snap2 = ring.snapshot();
    assert_eq!(snap2.count, 6);
    assert!((snap2.min_ms - 20.0).abs() < 1e-6);
    assert!((snap2.max_ms - 100.0).abs() < 1e-6);

    let registry = MetricsRegistry::new(32);
    registry.record("heartbeat", 12.5);
    registry.record("heartbeat", 25.0);
    assert!(registry.snapshot_metric("heartbeat").is_some());
}

#[test]
fn frame_codec_and_batch_router_roundtrip_batches() {
    assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);

    let encoder = FrameEncoder::new(8192);
    let decoder = FrameDecoder::new(8192);
    let frame = Frame::new(FLAG_BATCH, b"payload-data".to_vec());
    let wire = encoder.encode(&frame).expect("encode");
    let decoded = decoder.decode_all(&wire).expect("decode");
    assert_eq!(decoded, vec![frame]);

    let dir = TempDir::new("visible-router");
    let queue = JobQueue::open(&dir.join("spool")).expect("open queue");
    queue.enqueue("{\"priority\":\"bulk\",\"n\":1}").expect("enqueue bulk");
    queue
        .enqueue("{\"priority\":\"critical\",\"n\":2}")
        .expect("enqueue critical");
    queue.enqueue("{\"n\":3}").expect("enqueue normal");
    let jobs = queue.pending().expect("pending");

    let router = BatchRouter::new(4096, 10);
    let batches = router.pack(&jobs).expect("pack batches");
    assert_eq!(batches.len(), 3);
    assert_eq!(batches[0].lane, PriorityLane::Critical);
    assert_eq!(batches[1].lane, PriorityLane::Normal);
    assert_eq!(batches[2].lane, PriorityLane::Bulk);

    let backoff = BackoffPolicy::default();
    let d0 = backoff.delay_ms(0, "job-1").expect("attempt 0");
    let d1 = backoff.delay_ms(1, "job-1").expect("attempt 1");
    assert!(d1 >= d0);
    assert!(backoff.delay_ms(5, "job-1").is_none());
}

#[test]
fn alert_evaluator_enforces_hysteresis_and_recovery() {
    let rules = parse_rules(
        "# alert rules\n\
         backlog: spool_pending >= 50 for 30s cooldown 60s severity=critical\n",
    )
    .expect("parse rules");
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].severity, Severity::Critical);

    let mut eval = AlertEvaluator::new(rules);
    let mut m = BTreeMap::new();
    m.insert("spool_pending".to_string(), 75.0);

    // At t=100, enters Pending (not yet Firing).
    let t1 = eval.evaluate_at(100, &m);
    assert!(t1.is_empty());
    assert_eq!(eval.active_alerts()[0].state, AlertState::Pending);

    // At t=135 (35s >= 30s), transitions to Firing.
    let t2 = eval.evaluate_at(135, &m);
    assert_eq!(t2.len(), 1);
    assert_eq!(t2[0].to, AlertState::Firing);
    assert_eq!(eval.firing_count(), 1);

    // Recovery back to Normal.
    m.insert("spool_pending".to_string(), 5.0);
    let t3 = eval.evaluate_at(150, &m);
    assert_eq!(t3.len(), 1);
    assert_eq!(t3[0].to, AlertState::Normal);
    assert_eq!(eval.firing_count(), 0);
}

#[test]
fn status_server_serves_health_metrics_and_json_api() {
    let dir = TempDir::new("visible-web");
    let telemetry = collect_host_snapshot(&dir.join("spool"), SystemTime::now());
    let view = StatusView {
        run_id: "run-visible".to_string(),
        pid: std::process::id(),
        uptime_secs: 42,
        ready: true,
        config_generation: 3,
        cycles_completed: 7,
        completions_total: 12,
        telemetry: telemetry.clone(),
        latencies: BTreeMap::new(),
        alerts: Vec::new(),
    };

    let req = parse_http_request("GET /api/status HTTP/1.1\r\nHost: localhost\r\n\r\n")
        .expect("parse request");
    let resp = route_request(&req, &view);
    assert_eq!(resp.status_code, 200);
    assert!(resp.body.contains("\"run_id\":\"run-visible\""));

    let mut enc = PromEncoder::new();
    enc.header("opctl_test_total", MetricType::Counter, "test counter")
        .sample_u64("opctl_test_total", &[("env", "dev")], 5);
    assert!(enc.finish().contains("opctl_test_total{env=\"dev\"} 5"));

    let prom_doc = render_daemon_metrics("run-visible", 42, 3, 7, 12, &telemetry, &BTreeMap::new(), &[]);
    assert!(prom_doc.contains("opctl_uptime_seconds 42"));

    // Live loopback HTTP/1.1 scrape of /metrics.
    let server = StatusServer::bind("127.0.0.1:0").expect("bind status server");
    let addr = server.local_addr();
    let view_clone = view.clone();
    let handle = thread::spawn(move || server.accept_one(&view_clone).expect("serve one"));

    let mut stream = TcpStream::connect(addr).expect("connect status server");
    stream
        .write_all(b"GET /metrics HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n")
        .expect("write GET /metrics");
    let mut raw = String::new();
    stream.read_to_string(&mut raw).expect("read /metrics");
    handle.join().expect("server thread joined");
    assert!(raw.starts_with("HTTP/1.1 200 OK"));
    assert!(raw.contains("opctl_cycles_total 7"));
}

#[test]
fn export_bundle_and_config_diff_and_new_cli_subcommands_work() {
    let dir = TempDir::new("visible-export");
    let config = support::config(dir.path());
    let logger = Logger::open(&config.log_path, Level::Info, 65_536).expect("open logger");
    logger.info("service healthy");
    logger.flush().expect("flush");

    let diff = diff_config_text("poll_interval_ms = 500\n", "poll_interval_ms = 1000\n");
    assert_eq!(diff[0].kind, DiffKind::Modified);
    let unified = render_unified_diff("poll_interval_ms = 500\n", "poll_interval_ms = 1000\n");
    assert!(unified.contains("-poll_interval_ms = 500"));
    assert!(unified.contains("+poll_interval_ms = 1000"));

    assert_eq!(
        redact_secrets("api_token = \"dev-tok\"\nAuthorization: Bearer abc123\n"),
        "api_token = \"[REDACTED]\"\nAuthorization: Bearer [REDACTED]\n"
    );

    let bundle_path = dir.join("diag.ndjson");
    let bundle = SupportBundleBuilder::new(&config)
        .with_options(BundleOptions::default())
        .build(SystemTime::now());
    bundle.write_ndjson(&bundle_path).expect("write bundle");
    let content = fs::read_to_string(&bundle_path).expect("read bundle");
    assert!(content.contains("\"type\":\"meta\""));
    assert!(!content.contains("unit-test-token"));

    // Verify new CLI subcommand parsing and flag validation.
    let inv = parse_args(vec![
        "--config".into(),
        "/tmp/a.toml".into(),
        "metrics".into(),
        "--prom".into(),
        "--config".into(),
        "/tmp/b.toml".into(),
    ])
    .expect("parse metrics");
    assert_eq!(inv.command, Command::Metrics { prom: true });
    assert_eq!(inv.config_path.to_str(), Some("/tmp/b.toml"));
    assert!(parse_args(vec!["metrics".into(), "--dry-run".into()]).is_err());
}
