//! Embedded HTTP/1.1 status, health, JSON API, and Prometheus `/metrics` server.

use std::collections::BTreeMap;
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::time::Duration;

use crate::collectors::HostTelemetrySnapshot;
use crate::processors::alert_rules::ActiveAlert;
use crate::processors::ring_metrics::LatencySummary;
use crate::web::prom_format;
use crate::web::{html_escape, json_escape, parse_query_string, HttpRequest, StatusResponse};

const MAX_REQUEST_BYTES: usize = 16 * 1024;

/// Immutable snapshot of daemon state rendered by HTTP endpoints.
#[derive(Clone, Debug)]
pub struct StatusView {
    pub run_id: String,
    pub pid: u32,
    pub uptime_secs: u64,
    pub ready: bool,
    pub config_generation: u64,
    pub cycles_completed: u64,
    pub completions_total: u64,
    pub telemetry: HostTelemetrySnapshot,
    pub latencies: BTreeMap<String, LatencySummary>,
    pub alerts: Vec<ActiveAlert>,
}

/// Non-blocking embedded HTTP/1.1 listener for operator status and Prometheus scrapes.
pub struct StatusServer {
    listener: TcpListener,
    local_addr: SocketAddr,
}

impl StatusServer {
    pub fn bind(addr: &str) -> io::Result<Self> {
        let listener = TcpListener::bind(addr)?;
        listener.set_nonblocking(true)?;
        let local_addr = listener.local_addr()?;
        Ok(Self {
            listener,
            local_addr,
        })
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// Accept and handle all pending HTTP connections without blocking the daemon loop.
    pub fn poll(&self, view: &StatusView) -> io::Result<usize> {
        let mut served = 0usize;
        loop {
            match self.listener.accept() {
                Ok((mut stream, _peer)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                    let _ = serve_stream(&mut stream, view);
                    served += 1;
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => break,
                Err(err) => return Err(err),
            }
        }
        Ok(served)
    }

    /// Block for a single HTTP request and respond using `view`.
    pub fn accept_one(&self, view: &StatusView) -> io::Result<()> {
        self.listener.set_nonblocking(false)?;
        let (mut stream, _peer) = self.listener.accept()?;
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
        serve_stream(&mut stream, view)
    }
}

/// Read an HTTP/1.1 request from `stream`, dispatch it against `view`, and write the response.
pub fn serve_stream(stream: &mut TcpStream, view: &StatusView) -> io::Result<()> {
    let raw = read_http_head(stream)?;
    let response = match parse_http_request(&raw) {
        Ok(req) => route_request(&req, view),
        Err(msg) => StatusResponse::bad_request(&msg),
    };
    stream.write_all(&response.to_http_bytes())?;
    stream.flush()
}

fn read_http_head<R: Read>(reader: &mut R) -> io::Result<String> {
    let mut buf = Vec::with_capacity(512);
    let mut chunk = [0u8; 512];
    while buf.len() < MAX_REQUEST_BYTES {
        let n = match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        let remaining = MAX_REQUEST_BYTES - buf.len();
        buf.extend_from_slice(&chunk[..n.min(remaining)]);
        if buf.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// Parse an HTTP/1.1 request head into an `HttpRequest`.
pub fn parse_http_request(raw: &str) -> Result<HttpRequest, String> {
    let head = raw.split("\r\n\r\n").next().unwrap_or(raw);
    let mut lines = head.split("\r\n");
    let request_line = lines
        .next()
        .filter(|line| !line.trim().is_empty())
        .ok_or_else(|| "empty HTTP request".to_string())?;

    let mut parts = request_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| "missing HTTP method".to_string())?
        .to_string();
    let target = parts
        .next()
        .ok_or_else(|| "missing HTTP target".to_string())?;
    let version = parts
        .next()
        .ok_or_else(|| "missing HTTP version".to_string())?;
    if !version.starts_with("HTTP/1.") {
        return Err(format!("unsupported HTTP version `{}`", version));
    }

    let (path_raw, query_raw) = match target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (target, ""),
    };
    let path = normalize_path(path_raw);
    let query = parse_query_string(query_raw);

    let mut headers = BTreeMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    Ok(HttpRequest {
        method,
        path,
        query,
        headers,
    })
}

fn normalize_path(path: &str) -> String {
    if path.len() > 1 && path.ends_with('/') {
        path.trim_end_matches('/').to_string()
    } else if path.is_empty() {
        "/".to_string()
    } else {
        path.to_string()
    }
}

/// Pure route dispatcher mapping an `HttpRequest` and `StatusView` to a `StatusResponse`.
pub fn route_request(request: &HttpRequest, view: &StatusView) -> StatusResponse {
    if request.method != "GET" && request.method != "HEAD" {
        return StatusResponse::method_not_allowed(&request.method);
    }

    let mut response = match request.path.as_str() {
        "/healthz" => StatusResponse::ok(
            "application/json; charset=utf-8",
            format!(
                "{{\"status\":\"ok\",\"run_id\":{},\"pid\":{}}}",
                json_escape(&view.run_id),
                view.pid
            ),
        ),
        "/readyz" => {
            if view.ready {
                StatusResponse::ok(
                    "application/json; charset=utf-8",
                    "{\"ready\":true,\"reason\":\"ok\"}",
                )
            } else {
                StatusResponse::service_unavailable(
                    "{\"ready\":false,\"reason\":\"not_ready\"}",
                )
            }
        }
        "/metrics" => {
            let body = prom_format::render_daemon_metrics(
                &view.run_id,
                view.uptime_secs,
                view.config_generation,
                view.cycles_completed,
                view.completions_total,
                &view.telemetry,
                &view.latencies,
                &view.alerts,
            );
            StatusResponse::ok("text/plain; version=0.0.4; charset=utf-8", body)
        }
        "/api/status" => {
            StatusResponse::ok("application/json; charset=utf-8", render_status_json(view))
        }
        "/api/alerts" => {
            StatusResponse::ok("application/json; charset=utf-8", render_alerts_json(view))
        }
        "/api/spool" => {
            StatusResponse::ok("application/json; charset=utf-8", render_spool_json(view))
        }
        "/" => StatusResponse::ok("text/html; charset=utf-8", render_dashboard_html(view)),
        other => StatusResponse::not_found(other),
    };

    if request.method == "HEAD" {
        response.body.clear();
    }
    response
}

pub fn render_status_json(view: &StatusView) -> String {
    format!(
        "{{\"run_id\":{},\"pid\":{},\"version\":{},\"uptime_secs\":{},\"ready\":{},\"config_generation\":{},\"cycles_completed\":{},\"completions_total\":{},\"pending_jobs\":{},\"inflight_jobs\":{},\"active_alerts\":{},\"mem_used_ratio\":{:.4}}}",
        json_escape(&view.run_id),
        view.pid,
        json_escape(crate::cli::VERSION),
        view.uptime_secs,
        view.ready,
        view.config_generation,
        view.cycles_completed,
        view.completions_total,
        view.telemetry.spool.pending.count,
        view.telemetry.spool.inflight.count,
        view.alerts.len(),
        view.telemetry.proc_metrics.memory.used_ratio()
    )
}

fn render_alerts_json(view: &StatusView) -> String {
    let mut items = Vec::with_capacity(view.alerts.len());
    for alert in &view.alerts {
        items.push(format!(
            "{{\"name\":{},\"metric\":{},\"severity\":{},\"state\":{},\"value\":{:.4},\"threshold\":{:.4},\"summary\":{}}}",
            json_escape(&alert.name),
            json_escape(&alert.metric),
            json_escape(alert.severity.as_str()),
            json_escape(alert.state.as_str()),
            alert.value,
            alert.threshold,
            json_escape(&alert.summary)
        ));
    }
    format!("{{\"alerts\":[{}]}}", items.join(","))
}

fn render_spool_json(view: &StatusView) -> String {
    let sp = &view.telemetry.spool;
    format!(
        "{{\"pending\":{{\"count\":{},\"bytes\":{},\"oldest_secs\":{}}},\"inflight\":{{\"count\":{},\"bytes\":{},\"oldest_secs\":{}}},\"done\":{{\"count\":{},\"bytes\":{}}},\"abandoned\":{{\"count\":{},\"bytes\":{}}},\"orphan_tmp\":{{\"count\":{},\"bytes\":{}}}}}",
        sp.pending.count,
        sp.pending.total_bytes,
        sp.pending.oldest_age_secs,
        sp.inflight.count,
        sp.inflight.total_bytes,
        sp.inflight.oldest_age_secs,
        sp.done.count,
        sp.done.total_bytes,
        sp.abandoned.count,
        sp.abandoned.total_bytes,
        sp.orphan_tmp_count,
        sp.orphan_tmp_bytes
    )
}

fn render_dashboard_html(view: &StatusView) -> String {
    let mut alert_rows = String::new();
    if view.alerts.is_empty() {
        alert_rows.push_str("<tr><td colspan=\"4\">No active alerts</td></tr>");
    } else {
        for alert in &view.alerts {
            alert_rows.push_str(&format!(
                "<tr><td>{}</td><td>{}</td><td>{}</td><td>{:.2}</td></tr>",
                html_escape(&alert.name),
                html_escape(alert.severity.as_str()),
                html_escape(alert.state.as_str()),
                alert.value
            ));
        }
    }

    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>opctl status</title></head>\
         <body><h1>opctl {}</h1>\
         <p>Run: <code>{}</code> | PID: {} | Uptime: {}s | Gen: {}</p>\
         <ul><li>Pending jobs: {}</li><li>Inflight jobs: {}</li><li>Completions: {}</li><li>Host memory used: {:.1}%</li></ul>\
         <h2>Alerts</h2><table><thead><tr><th>Rule</th><th>Severity</th><th>State</th><th>Value</th></tr></thead><tbody>{}</tbody></table>\
         <p><a href=\"/metrics\">/metrics</a> | <a href=\"/api/status\">/api/status</a> | <a href=\"/api/spool\">/api/spool</a></p>\
         </body></html>",
        html_escape(crate::cli::VERSION),
        html_escape(&view.run_id),
        view.pid,
        view.uptime_secs,
        view.config_generation,
        view.telemetry.spool.pending.count,
        view.telemetry.spool.inflight.count,
        view.completions_total,
        view.telemetry.proc_metrics.memory.used_ratio() * 100.0,
        alert_rows
    )
}
