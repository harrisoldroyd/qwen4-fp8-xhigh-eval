use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::Duration;

use crate::config::Config;
use crate::error::AppError;
use crate::logging::Logger;
use crate::rate_limit::RateLimiter;

#[derive(Clone, Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

pub struct ApiClient {
    endpoint: String,
    token: String,
    limiter: RateLimiter,
    max_retries: u32,
}

impl ApiClient {
    pub fn new(endpoint: impl Into<String>, token: impl Into<String>, max_retries: u32) -> Self {
        Self {
            endpoint: endpoint.into(),
            token: token.into(),
            limiter: RateLimiter::new(8, 8),
            max_retries: max_retries.max(1),
        }
    }

    pub fn from_config(config: &Config) -> Self {
        Self::new(&config.api_url, &config.api_token, config.max_retries)
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub fn heartbeat(&mut self, logger: &Logger, payload: &str) -> Result<HttpResponse, AppError> {
        if !self.limiter.try_acquire() {
            return Err(AppError::new("api rate limit reached"));
        }
        log_request(logger, "POST", self.endpoint_path(), &self.token);
        self.request("POST", self.endpoint_path(), payload)
    }

    /// Health checks are safe to repeat; the retry loop is deliberate.
    pub fn health(&mut self, logger: &Logger) -> Result<HttpResponse, AppError> {
        log_request(logger, "GET", "/health", &self.token);
        let mut last_error = None;
        for attempt in 0..self.max_retries {
            if !self.limiter.try_acquire() {
                return Err(AppError::new("api rate limit reached"));
            }
            match self.request("GET", "/health", "") {
                Ok(response) => return Ok(response),
                Err(error) => {
                    logger.debug(&format!("health attempt {} failed: {}", attempt + 1, error));
                    last_error = Some(error);
                }
            }
        }
        Err(last_error.unwrap_or_else(|| AppError::new("health check failed")))
    }

    fn endpoint_path(&self) -> &str {
        match self.endpoint.find("://") {
            Some(index) => {
                let rest = &self.endpoint[index + 3..];
                match rest.find('/') {
                    Some(path) => &rest[path..],
                    None => "/",
                }
            }
            None => "/",
        }
    }

    fn request(&self, method: &str, path: &str, body: &str) -> Result<HttpResponse, AppError> {
        let (authority, _) = split_endpoint(&self.endpoint)?;
        let address = authority
            .to_socket_addrs()
            .map_err(|error| AppError::from_io(format!("resolve {}", authority), error))?
            .next()
            .ok_or_else(|| AppError::new(format!("no address found for {}", authority)))?;

        let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(2))
            .map_err(|error| AppError::from_io(format!("connect to {}", authority), error))?;
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .map_err(|error| AppError::from_io("configure read timeout", error))?;
        stream
            .set_write_timeout(Some(Duration::from_secs(2)))
            .map_err(|error| AppError::from_io("configure write timeout", error))?;

        let request = format!(
            "{} {} HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            method,
            path,
            authority,
            self.token,
            body.len(),
            body
        );
        stream
            .write_all(request.as_bytes())
            .map_err(|error| AppError::from_io("write api request", error))?;
        stream
            .flush()
            .map_err(|error| AppError::from_io("flush api request", error))?;

        let mut raw = String::new();
        stream
            .read_to_string(&mut raw)
            .map_err(|error| AppError::from_io("read api response", error))?;
        parse_http_response(&raw)
    }
}

fn split_endpoint(endpoint: &str) -> Result<(&str, &str), AppError> {
    let rest = endpoint
        .strip_prefix("http://")
        .ok_or_else(|| AppError::new(format!("unsupported endpoint `{}`", endpoint)))?;
    if let Some((authority, path)) = rest.split_once('/') {
        if authority.is_empty() {
            return Err(AppError::new("endpoint is missing a host"));
        }
        Ok((authority, path))
    } else {
        Ok((rest, "/"))
    }
}

fn parse_http_response(raw: &str) -> Result<HttpResponse, AppError> {
    let (headers, body) = raw
        .split_once("\r\n\r\n")
        .ok_or_else(|| AppError::new("malformed api response"))?;
    let mut header_lines = headers.lines();
    let status_line = header_lines
        .next()
        .ok_or_else(|| AppError::new("api response has no status line"))?;
    let mut parts = status_line.split_whitespace();
    let _version = parts
        .next()
        .ok_or_else(|| AppError::new("api response has no protocol version"))?;
    let status = parts
        .next()
        .ok_or_else(|| AppError::new("api response has no status code"))?
        .parse::<u16>()
        .map_err(|_| AppError::new("api response has an invalid status code"))?;

    let is_chunked = header_lines.any(|line| {
        line.starts_with("Transfer-Encoding:") && line.contains("chunked")
    });
    let decoded_body = if is_chunked {
        decode_chunked_body(body)?
    } else {
        body.to_string()
    };

    Ok(HttpResponse {
        status,
        body: decoded_body,
    })
}

fn decode_chunked_body(raw: &str) -> Result<String, AppError> {
    let mut output = String::new();
    let mut lines = raw.split("\r\n");
    while let Some(size_line) = lines.next() {
        let trimmed = size_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let size = usize::from_str_radix(trimmed, 16)
            .map_err(|_| AppError::new("invalid chunk size in api response"))?;
        if size == 0 {
            break;
        }
        let data = lines
            .next()
            .ok_or_else(|| AppError::new("truncated chunked api response"))?;
        output.push_str(data);
    }
    Ok(output)
}

/// Record an outbound API request at debug level. The bearer token is never
/// written to the log; only a redaction marker is emitted.
pub fn log_request(logger: &Logger, method: &str, path: &str, _token: &str) {
    logger.debug(&format!(
        "api request method={} path={} authorization: Bearer [REDACTED]",
        method, path
    ));
}
