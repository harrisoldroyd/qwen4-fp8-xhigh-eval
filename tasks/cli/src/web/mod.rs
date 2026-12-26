//! Embedded stdlib HTTP/1.1 status dashboard and Prometheus exposition serializer.

pub mod prom_format;
pub mod status_server;

use std::collections::BTreeMap;

pub use prom_format::{MetricType, PromEncoder};
pub use status_server::{StatusServer, StatusView};

/// Parsed HTTP/1.1 request received by the embedded status server.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub query: BTreeMap<String, String>,
    pub headers: BTreeMap<String, String>,
}

/// Outbound HTTP/1.1 response rendered by the embedded status server.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StatusResponse {
    pub status_code: u16,
    pub reason: &'static str,
    pub content_type: &'static str,
    pub body: String,
}

impl StatusResponse {
    pub fn ok(content_type: &'static str, body: impl Into<String>) -> Self {
        Self {
            status_code: 200,
            reason: "OK",
            content_type,
            body: body.into(),
        }
    }

    pub fn not_found(path: &str) -> Self {
        Self {
            status_code: 404,
            reason: "Not Found",
            content_type: "application/json; charset=utf-8",
            body: format!("{{\"error\":\"not_found\",\"path\":{}}}", json_escape(path)),
        }
    }

    pub fn method_not_allowed(method: &str) -> Self {
        Self {
            status_code: 405,
            reason: "Method Not Allowed",
            content_type: "application/json; charset=utf-8",
            body: format!(
                "{{\"error\":\"method_not_allowed\",\"method\":{}}}",
                json_escape(method)
            ),
        }
    }

    pub fn bad_request(message: &str) -> Self {
        Self {
            status_code: 400,
            reason: "Bad Request",
            content_type: "application/json; charset=utf-8",
            body: format!(
                "{{\"error\":\"bad_request\",\"message\":{}}}",
                json_escape(message)
            ),
        }
    }

    pub fn service_unavailable(body: impl Into<String>) -> Self {
        Self {
            status_code: 503,
            reason: "Service Unavailable",
            content_type: "application/json; charset=utf-8",
            body: body.into(),
        }
    }

    pub fn to_http_bytes(&self) -> Vec<u8> {
        let header = format!(
            "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            self.status_code,
            self.reason,
            self.content_type,
            self.body.len()
        );
        let mut bytes = Vec::with_capacity(header.len() + self.body.len());
        bytes.extend_from_slice(header.as_bytes());
        bytes.extend_from_slice(self.body.as_bytes());
        bytes
    }
}

pub fn json_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

pub fn html_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#x27;"),
            other => out.push(other),
        }
    }
    out
}

pub fn parse_query_string(raw: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        match pair.split_once('=') {
            Some((k, v)) => {
                map.insert(k.to_string(), v.to_string());
            }
            None => {
                map.insert(pair.to_string(), String::new());
            }
        }
    }
    map
}
