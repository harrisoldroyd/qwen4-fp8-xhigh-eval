use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::cleanup;
use crate::client::ApiClient;
use crate::collectors;
use crate::config::{Config, ConfigStore};
use crate::control::{self, ControlListener};
use crate::error::AppError;
use crate::logging::{self, Level, Logger};
use crate::processors::alert_rules::{self, AlertEvaluator};
use crate::processors::ring_metrics::MetricsRegistry;
use crate::queue::{Job, JobQueue};
use crate::registry::WorkRegistry;
use crate::signals;
use crate::web::prom_format;
use crate::web::status_server::{StatusServer, StatusView};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShutdownContext {
    pub run_id: String,
    pub reason: String,
    pub deadline_ms: u64,
}

impl ShutdownContext {
    pub fn new(run_id: impl Into<String>, reason: impl Into<String>, deadline_ms: u64) -> Self {
        Self {
            run_id: run_id.into(),
            reason: reason.into(),
            deadline_ms,
        }
    }
}

impl Default for ShutdownContext {
    fn default() -> Self {
        Self {
            run_id: "unknown".to_string(),
            reason: "unknown".to_string(),
            deadline_ms: 0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DrainReport {
    pub processed: usize,
    pub abandoned: usize,
    pub context: ShutdownContext,
}

pub fn shutdown_drain<F>(
    queue: &JobQueue,
    context: &ShutdownContext,
    mut process: F,
) -> Result<DrainReport, AppError>
where
    F: FnMut(&Job, &ShutdownContext),
{
    let (abandoned, processed) = drain_pending_for_shutdown(queue, context, &mut process)?;
    Ok(DrainReport {
        processed,
        abandoned,
        context: context.clone(),
    })
}

fn drain_pending_for_shutdown<F>(
    queue: &JobQueue,
    context: &ShutdownContext,
    process: &mut F,
) -> Result<(usize, usize), AppError>
where
    F: FnMut(&Job, &ShutdownContext),
{
    let jobs = queue
        .pending()
        .map_err(|error| AppError::from_io("list pending work during shutdown", error))?;
    let mut processed = 0usize;
    let mut abandoned = 0usize;
    for job in jobs {
        let past_deadline =
            context.deadline_ms > 0 && crate::rate_limit::now_millis() >= context.deadline_ms;
        if past_deadline {
            abandoned += queue
                .abandon_pending()
                .map_err(|error| AppError::from_io("abandon remaining work during shutdown", error))?;
            break;
        }
        process(&job, context);
        queue
            .complete(&job)
            .map_err(|error| AppError::from_io("complete drained job during shutdown", error))?;
        processed += 1;
    }
    Ok((abandoned, processed))
}

/// Run a maintenance operation and then sweep the spool directory using an explicit timestamp.
pub fn run_with_cleanup_at<F>(
    spool_dir: &Path,
    older_than_secs: u64,
    now: SystemTime,
    body: F,
) -> Result<(), AppError>
where
    F: FnOnce() -> Result<(), AppError>,
{
    let result = body();
    if result.is_ok() {
        cleanup::run(spool_dir, older_than_secs, now, false, None)?;
    }
    result
}

/// Run a maintenance operation and then sweep the spool directory.
pub fn run_with_cleanup<F>(spool_dir: &Path, older_than_secs: u64, body: F) -> Result<(), AppError>
where
    F: FnOnce() -> Result<(), AppError>,
{
    run_with_cleanup_at(spool_dir, older_than_secs, SystemTime::now(), body)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ServiceState {
    Running { pid: u32 },
    Stale { pid: u32 },
    Stopped,
}

impl std::fmt::Display for ServiceState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ServiceState::Running { pid } => write!(f, "running (pid {})", pid),
            ServiceState::Stale { pid } => write!(f, "stale (pid {} has no control socket)", pid),
            ServiceState::Stopped => f.write_str("stopped"),
        }
    }
}

pub fn read_pid(path: &Path) -> Option<u32> {
    let text = fs::read_to_string(path).ok()?;
    text.trim().parse::<u32>().ok()
}

fn process_exists(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    Path::new("/proc").exists() && Path::new(&format!("/proc/{}", pid)).exists()
}

pub fn status_from_files(pid_path: &Path, socket_path: &Path) -> ServiceState {
    let pid = match read_pid(pid_path) {
        Some(pid) => pid,
        None => return ServiceState::Stopped,
    };
    if !process_exists(pid) {
        return ServiceState::Stopped;
    }
    if !socket_path.exists() {
        return ServiceState::Stale { pid };
    }
    ServiceState::Running { pid }
}

fn new_run_id() -> String {
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("run-{}-{}", std::process::id(), stamp)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RuntimeMetrics {
    pub config_generation: u64,
    pub cycles_completed: u64,
    pub last_reload_ms: u64,
    pub last_summary: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusSnapshot {
    pub config_generation: u64,
    pub cycles_completed: u64,
    pub api_url: String,
    pub log_level: String,
    pub poll_interval_ms: u64,
    pub summary: String,
}

/// Shared daemon state accessed concurrently by config reloaders and status observers.
#[derive(Clone)]
pub struct RuntimeCoordinator {
    config: Arc<Mutex<Config>>,
    metrics: Arc<Mutex<RuntimeMetrics>>,
}

impl RuntimeCoordinator {
    pub fn new(config: Config) -> Self {
        Self {
            config: Arc::new(Mutex::new(config)),
            metrics: Arc::new(Mutex::new(RuntimeMetrics::default())),
        }
    }

    pub fn update_config(&self, next: Config) -> u64 {
        let summary = format!(
            "url={} level={} poll={}ms",
            next.api_url, next.log_level, next.poll_interval_ms
        );
        // Acquire the metrics lock before the config lock, matching the order
        // used by status_snapshot, to avoid a lock-order inversion deadlock
        // between concurrent reloaders and status observers.
        let mut metrics = self.metrics.lock().unwrap();
        let mut config = self.config.lock().unwrap();
        *config = next;
        metrics.config_generation = metrics.config_generation.saturating_add(1);
        metrics.last_reload_ms = crate::rate_limit::now_millis();
        metrics.last_summary = summary;
        metrics.config_generation
    }

    pub fn record_cycle(&self) {
        let mut metrics = self.metrics.lock().unwrap();
        metrics.cycles_completed = metrics.cycles_completed.saturating_add(1);
    }

    pub fn status_snapshot(&self) -> StatusSnapshot {
        let metrics = self.metrics.lock().unwrap();
        let summary = format!(
            "gen={} cycles={} last={}",
            metrics.config_generation, metrics.cycles_completed, metrics.last_summary
        );
        let config = self.config.lock().unwrap();
        StatusSnapshot {
            config_generation: metrics.config_generation,
            cycles_completed: metrics.cycles_completed,
            api_url: config.api_url.clone(),
            log_level: config.log_level.clone(),
            poll_interval_ms: config.poll_interval_ms,
            summary,
        }
    }
}

pub struct Runtime {
    config: Config,
    config_store: Option<ConfigStore>,
    coordinator: RuntimeCoordinator,
    logger: Logger,
    listener: ControlListener,
    status_server: Option<StatusServer>,
    queue: JobQueue,
    registry: WorkRegistry,
    metrics: MetricsRegistry,
    alerts: AlertEvaluator,
    started_at: Instant,
    stop: Arc<AtomicBool>,
    run_id: String,
}

impl Runtime {
    pub fn start(config: Config) -> Result<Self, AppError> {
        if let Some(parent) = config.pid_path.parent() {
            fs::create_dir_all(parent).map_err(|error| {
                AppError::from_io(format!("create pid directory {}", parent.display()), error)
            })?;
        }
        let pid_text = format!("{}\n", std::process::id());
        loop {
            match fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&config.pid_path)
            {
                Ok(mut file) => {
                    file.write_all(pid_text.as_bytes()).map_err(|error| {
                        let _ = fs::remove_file(&config.pid_path);
                        AppError::from_io(
                            format!("write pid file {}", config.pid_path.display()),
                            error,
                        )
                    })?;
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    if let Some(existing) = read_pid(&config.pid_path) {
                        if process_exists(existing) {
                            return Err(AppError::new(format!(
                                "pid file {} is already held by live process {}",
                                config.pid_path.display(),
                                existing
                            )));
                        }
                    }
                    let _ = fs::remove_file(&config.pid_path);
                }
                Err(error) => {
                    return Err(AppError::from_io(
                        format!("create pid file {}", config.pid_path.display()),
                        error,
                    ));
                }
            }
        }

        let listener = match ControlListener::bind(&config.socket_path) {
            Ok(listener) => listener,
            Err(error) => {
                let _ = fs::remove_file(&config.pid_path);
                return Err(AppError::from_io(
                    format!("bind control socket {}", config.socket_path.display()),
                    error,
                ));
            }
        };
        let queue = match JobQueue::open(&config.spool_dir) {
            Ok(queue) => queue,
            Err(error) => {
                drop(listener);
                let _ = fs::remove_file(&config.socket_path);
                let _ = fs::remove_file(&config.pid_path);
                return Err(AppError::from_io(
                    format!("open spool directory {}", config.spool_dir.display()),
                    error,
                ));
            }
        };
        let logger = match Logger::open(
            &config.log_path,
            Level::parse(&config.log_level).unwrap_or(Level::Info),
            config.max_log_bytes,
        ) {
            Ok(logger) => logger,
            Err(error) => {
                drop(listener);
                let _ = fs::remove_file(&config.socket_path);
                let _ = fs::remove_file(&config.pid_path);
                return Err(AppError::from_io(
                    format!("open log file {}", config.log_path.display()),
                    error,
                ));
            }
        };

        let coordinator = RuntimeCoordinator::new(config.clone());
        // Bind the embedded HTTP status / Prometheus server. A failure here is
        // not fatal: the daemon keeps serving the control socket and the CLI
        // `status`/`metrics` commands. The error is logged below.
        let status_server = match StatusServer::bind(&config.status_bind) {
            Ok(server) => Some(server),
            Err(_) => None,
        };
        Ok(Self {
            config,
            config_store: None,
            coordinator,
            logger,
            listener,
            status_server,
            queue,
            registry: WorkRegistry::new(),
            metrics: MetricsRegistry::default(),
            alerts: AlertEvaluator::new(alert_rules::default_rules()),
            started_at: Instant::now(),
            stop: Arc::new(AtomicBool::new(false)),
            run_id: new_run_id(),
        })
    }

    pub fn run_id(&self) -> &str {
        &self.run_id
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn coordinator(&self) -> RuntimeCoordinator {
        self.coordinator.clone()
    }

    pub fn logger(&self) -> &Logger {
        &self.logger
    }

    pub fn queue(&self) -> &JobQueue {
        &self.queue
    }

    pub fn registry(&self) -> &WorkRegistry {
        &self.registry
    }

    pub fn metrics(&self) -> &MetricsRegistry {
        &self.metrics
    }

    pub fn alerts(&self) -> &AlertEvaluator {
        &self.alerts
    }

    /// Build a live `StatusView` suitable for the embedded HTTP status server and Prometheus endpoint.
    pub fn status_view(&self) -> StatusView {
        let now = SystemTime::now();
        let telemetry = collectors::collect_host_snapshot(&self.config.spool_dir, now);
        let snapshot = self.coordinator.status_snapshot();
        StatusView {
            run_id: self.run_id.clone(),
            pid: std::process::id(),
            uptime_secs: self.started_at.elapsed().as_secs(),
            ready: !self.stop.load(Ordering::SeqCst),
            config_generation: snapshot.config_generation,
            cycles_completed: snapshot.cycles_completed,
            completions_total: self.registry.total_completions(),
            telemetry,
            latencies: self.metrics.snapshot_all(),
            alerts: self.alerts.active_alerts(),
        }
    }

    pub fn set_config_store(&mut self, store: ConfigStore) {
        self.config_store = Some(store);
    }

    pub fn stop_handle(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.stop)
    }

    pub fn request_stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    pub fn shutdown(&mut self, context: &ShutdownContext) -> Result<DrainReport, AppError> {
        self.stop.store(true, Ordering::SeqCst);
        self.logger.info(&format!(
            "shutdown requested run={} reason={}",
            context.run_id, context.reason
        ));
        let report = shutdown_drain(&self.queue, context, |job, context| {
            self.logger.debug(&format!(
                "draining job {} during shutdown run={}",
                job.id, context.run_id
            ));
        })?;

        if signals::repeated() {
            return Err(AppError::new(
                "shutdown interrupted by a repeated termination signal",
            ));
        }

        if let Err(error) = self.listener.close() {
            self.logger
                .warn(&format!("control listener close failed: {}", error));
        }
        let _ = fs::remove_file(&self.config.socket_path);
        let _ = fs::remove_file(&self.config.pid_path);
        self.logger.info(&format!(
            "shutdown complete run={} processed={} abandoned={}",
            report.context.run_id, report.processed, report.abandoned
        ));
        self.logger
            .shutdown()
            .map_err(|error| AppError::from_io("flush log during shutdown", error))?;
        Ok(report)
    }

    /// Re-read the configuration file and apply settings that can change
    /// while the daemon is running.
    pub fn reload_config(&mut self) -> Result<(), AppError> {
        let store = self
            .config_store
            .as_mut()
            .ok_or_else(|| AppError::new("reload is unavailable without a configuration store"))?;
        let next = Config::load(store.path())?;
        let next_level = Level::parse(&next.log_level).ok_or_else(|| {
            AppError::new(format!("unknown log_level `{}`", next.log_level))
        })?;
        let next_logger = if next.log_path != self.config.log_path {
            Some(
                Logger::open(&next.log_path, next_level, next.max_log_bytes).map_err(|error| {
                    AppError::from_io(
                        format!("open log file {}", next.log_path.display()),
                        error,
                    )
                })?,
            )
        } else {
            None
        };
        let next_queue = if next.spool_dir != self.config.spool_dir {
            Some(JobQueue::open(&next.spool_dir).map_err(|error| {
                AppError::from_io(
                    format!("open spool directory {}", next.spool_dir.display()),
                    error,
                )
            })?)
        } else {
            None
        };
        store.reload()?;
        if let Some(reopened) = next_logger {
            self.logger = reopened;
        } else {
            self.logger.set_level(next_level);
        }
        if let Some(reopened) = next_queue {
            self.queue = reopened;
        }
        self.config = next.clone();
        self.coordinator.update_config(next);
        Ok(())
    }

    pub fn run_cycle(&mut self, client: &mut ApiClient) -> Result<(), AppError> {
        let payload = format!(
            "{{\"run_id\":\"{}\",\"pending_before\":{}}}",
            self.run_id,
            self.queue.pending_count()
        );
        self.queue
            .enqueue(&payload)
            .map_err(|error| AppError::from_io("enqueue heartbeat", error))?;

        let jobs = self
            .queue
            .pending()
            .map_err(|error| AppError::from_io("list pending work", error))?;
        for job in jobs {
            let started = Instant::now();
            match client.heartbeat(&self.logger, &job.payload) {
                Ok(response) if (200..300).contains(&response.status) => {
                    self.metrics
                        .record("heartbeat", started.elapsed().as_secs_f64() * 1000.0);
                    self.queue
                        .complete(&job)
                        .map_err(|error| AppError::from_io("complete heartbeat", error))?;
                    self.registry.record_completion(&job.id);
                    self.logger.debug(&format!(
                        "heartbeat {} accepted with {}",
                        job.id, response.status
                    ));
                }
                Ok(response) => {
                    self.metrics
                        .record("heartbeat_error", started.elapsed().as_secs_f64() * 1000.0);
                    self.registry.record_failure(&job.id);
                    let failures = self.registry.get(&job.id).failures;
                    if failures >= u64::from(self.config.max_retries.max(1)) {
                        // Permanent rejection: stop retrying this job once the
                        // configured retry budget is exhausted instead of
                        // re-offering it every cycle forever.
                        let _ = self.queue.abandon(&job);
                        self.logger.warn(&format!(
                            "heartbeat {} rejected with {} after {} attempts; abandoning",
                            job.id, response.status, failures
                        ));
                    } else {
                        self.logger.warn(&format!(
                            "heartbeat {} rejected with {} (attempt {}/{})",
                            job.id, response.status, failures, self.config.max_retries.max(1)
                        ));
                    }
                }
                Err(error) => {
                    self.metrics
                        .record("heartbeat_error", started.elapsed().as_secs_f64() * 1000.0);
                    self.registry.record_failure(&job.id);
                    self.logger
                        .warn(&format!("heartbeat {} failed: {}", job.id, error));
                    break;
                }
            }
        }
        self.evaluate_cycle_alerts();
        self.coordinator.record_cycle();
        if self.logger.should_rotate() {
            self.logger
                .rotate()
                .map_err(|error| AppError::from_io("rotate log", error))?;
        }
        Ok(())
    }

    pub fn poll_control(&mut self) -> Result<(), AppError> {
        while let Some(mut stream) = self
            .listener
            .try_accept()
            .map_err(|error| AppError::from_io("accept control connection", error))?
        {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
            let command = control::read_command(&mut stream)
                .map_err(|error| AppError::from_io("read control command", error))?;
            let response = self.handle_control(&command);
            stream
                .write_all(response.as_bytes())
                .map_err(|error| AppError::from_io("write control response", error))?;
            let _ = stream.flush();
        }
        Ok(())
    }

    /// Accept and serve any pending embedded HTTP status / Prometheus requests.
    /// Returns the number of requests served. Never fails the daemon loop.
    pub fn poll_status_server(&mut self) -> Result<usize, AppError> {
        let Some(server) = self.status_server.as_ref() else {
            return Ok(0);
        };
        let view = self.status_view();
        server
            .poll(&view)
            .map_err(|error| AppError::from_io("serve status request", error))
    }

    fn handle_control(&mut self, command: &str) -> String {
        match command.trim() {
            "ping" => "pong\n".to_string(),
            "status" => {
                let snapshot = self.coordinator.status_snapshot();
                format!(
                    "run={} pid={} uptime={}s pending={} completions={} gen={}\n",
                    self.run_id,
                    std::process::id(),
                    self.started_at.elapsed().as_secs(),
                    self.queue.pending_count(),
                    self.registry.total_completions(),
                    snapshot.config_generation
                )
            }
            "metrics" => {
                let view = self.status_view();
                prom_format::render_daemon_metrics(
                    &view.run_id,
                    view.uptime_secs,
                    view.config_generation,
                    view.cycles_completed,
                    view.completions_total,
                    &view.telemetry,
                    &view.latencies,
                    &view.alerts,
                )
            }
            "alerts" => {
                let active = self.alerts.active_alerts();
                if active.is_empty() {
                    "alerts=0\n".to_string()
                } else {
                    let names: Vec<String> = active
                        .iter()
                        .map(|a| format!("{}({})", a.name, a.state.as_str()))
                        .collect();
                    format!("alerts={} {}\n", active.len(), names.join(","))
                }
            }
            "reload" => match self.reload_config() {
                Ok(()) => "reloaded\n".to_string(),
                Err(error) => format!("reload failed: {}\n", error),
            },
            "shutdown" => {
                self.request_stop();
                "stopping\n".to_string()
            }
            other => format!("unknown command: {}\n", other),
        }
    }

    fn evaluate_cycle_alerts(&mut self) {
        let now = SystemTime::now();
        let now_secs = now
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let telemetry = collectors::collect_host_snapshot(&self.config.spool_dir, now);
        let mut samples = BTreeMap::new();
        samples.insert(
            "spool_pending".to_string(),
            telemetry.spool.pending.count as f64,
        );
        samples.insert(
            "host_mem_used_ratio".to_string(),
            telemetry.proc_metrics.memory.used_ratio(),
        );
        if let Some(hb) = self.metrics.snapshot_metric("heartbeat") {
            samples.insert("heartbeat_p99_ms".to_string(), hb.p99_ms);
        }
        for transition in self.alerts.evaluate_at(now_secs, &samples) {
            self.logger.warn(&format!(
                "alert {} transitioned {}->{} metric={} value={:.2} threshold={:.2}",
                transition.rule_name,
                transition.from.as_str(),
                transition.to.as_str(),
                transition.metric,
                transition.value,
                transition.threshold
            ));
        }
    }
}

impl Drop for Runtime {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.config.socket_path);
        let _ = fs::remove_file(&self.config.pid_path);
    }
}

pub fn run_foreground(config: Config, config_path: PathBuf) -> Result<(), AppError> {
    signals::install()?;
    let store = ConfigStore::load(config_path)?;
    let mut runtime = Runtime::start(config)?;
    runtime.set_config_store(store);
    runtime.logger.info(&format!(
        "daemon starting run={} pid={}",
        runtime.run_id,
        std::process::id()
    ));

    let mut client = ApiClient::from_config(runtime.config());
    let mut next_cycle = Instant::now();

    while !signals::triggered() && !runtime.stop.load(Ordering::SeqCst) {
        if let Err(error) = runtime.poll_control() {
            runtime
                .logger
                .warn(&format!("control channel error: {}", error));
        }
        if let Err(error) = runtime.poll_status_server() {
            runtime
                .logger
                .warn(&format!("status server error: {}", error));
        }
        if Instant::now() >= next_cycle {
            let spool = runtime.config().spool_dir.clone();
            let retention = runtime.config().cleanup_after_secs;
            if let Err(error) =
                run_with_cleanup(&spool, retention, || runtime.run_cycle(&mut client))
            {
                runtime
                    .logger
                    .warn(&format!("work cycle failed: {}", error));
            }
            let poll_interval = Duration::from_millis(runtime.config().poll_interval_ms.max(50));
            next_cycle = Instant::now() + poll_interval;
        }
        std::thread::sleep(Duration::from_millis(40));
    }

    let reason = if signals::last_signal() != 0 {
        signals::last_signal_name().to_string()
    } else {
        "control".to_string()
    };
    let context = ShutdownContext::new(
        runtime.run_id.clone(),
        reason,
        crate::rate_limit::now_millis().saturating_add(5_000),
    );
    runtime.shutdown(&context)?;
    Ok(())
}

pub fn run_background(config: &Config) -> Result<u32, AppError> {
    let current = std::env::current_exe()
        .map_err(|error| AppError::from_io("locate opctl executable", error))?;
    let mut arguments: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if !arguments.iter().any(|value| value == "--foreground") {
        arguments.push(std::ffi::OsString::from("--foreground"));
    }
    let mut child = Command::new(current)
        .args(arguments)
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| AppError::from_io("launch daemon", error))?;

    let deadline = Instant::now() + Duration::from_secs(3);
    while Instant::now() < deadline {
        if config.pid_path.exists() && config.socket_path.exists() {
            return Ok(read_pid(&config.pid_path).unwrap_or(child.id()));
        }
        if let Some(status) = child
            .try_wait()
            .map_err(|error| AppError::from_io("wait for daemon", error))?
        {
            return Err(AppError::new(format!(
                "daemon exited during startup with {}",
                status
            )));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err(AppError::new(
        "daemon did not become ready within 3 seconds",
    ))
}

/// Open the configured logger for commands that want structured output.
pub fn open_logger(config: &Config) -> Result<Logger, AppError> {
    logging::open_from_config(config)
        .map_err(|error| AppError::from_io(format!("open {}", config.log_path.display()), error))
}

pub fn wait_for_shutdown_handle(handle: Arc<AtomicBool>, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if handle.load(Ordering::SeqCst) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

pub fn control_request(socket_path: &Path, command: &str) -> Result<String, AppError> {
    control::request(socket_path, command)
}
