use std::collections::BTreeMap;
use std::env;
use std::path::PathBuf;
use std::time::SystemTime;

use crate::cleanup;
use crate::collectors;
use crate::config::{self, Config};
use crate::daemon;
use crate::error::AppError;
use crate::export::{BundleOptions, SupportBundleBuilder};
use crate::processors::log_filter::{self, LogFilter, LogQuery};
use crate::restore;
use crate::web::prom_format;

/// Version reported by `opctl --version`.
pub const VERSION: &str = "0.5.3";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    Run {
        foreground: bool,
    },
    Status {
        json: bool,
    },
    Reload,
    Cleanup {
        dry_run: bool,
    },
    Restore {
        snapshot: PathBuf,
        target: PathBuf,
        force: bool,
    },
    Metrics {
        prom: bool,
    },
    Inspect {
        query: Option<String>,
        tail_bytes: usize,
    },
    Export {
        output: PathBuf,
    },
    Help,
    Version,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Invocation {
    pub command: Command,
    pub config_path: PathBuf,
    pub verbose: bool,
}

pub fn help_text() -> &'static str {
    "opctl - operator tooling for the local relay service

USAGE:
    opctl <COMMAND> [OPTIONS]

COMMANDS:
    run       Start the daemon (background by default)
    status    Show daemon and queue status
    reload    Reload the configuration file in a running daemon
    cleanup   Remove stale spool files
    restore   Restore a snapshot into a target directory
    metrics   Print host and spool telemetry (or Prometheus exposition text)
    inspect   Filter and display recent daemon log records
    export    Write a redacted NDJSON diagnostics support bundle

OPTIONS:
    --config <PATH>     Configuration file
    --foreground        Keep the daemon attached to the terminal (run only)
    --dry-run           Report cleanup candidates without deleting (cleanup only)
    --snapshot <PATH>   Snapshot archive file to materialize (restore only)
    --target <DIR>      Destination directory for restore (restore only)
    --force             Replace existing files during restore (restore only)
    --json              Emit machine readable status (status only)
    --prom              Emit Prometheus exposition text (metrics only)
    --query <EXPR>      Structured log filter expression (inspect only)
    --tail-bytes <N>    Maximum trailing log bytes to inspect (inspect only)
    --output <PATH>     Destination path for support bundle (export only)
    -v, --verbose       Enable debug output
    -h, --help          Show this help
    -V, --version       Show the version
"
}

pub fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Invocation, AppError> {
    let args: Vec<String> = args.into_iter().collect();
    if args.is_empty() {
        return Ok(Invocation {
            command: Command::Help,
            config_path: config::default_config_path(),
            verbose: false,
        });
    }

    let mut config_path = config::default_config_path();
    let mut verbose = false;
    let mut foreground = false;
    let mut dry_run = false;
    let mut force = false;
    let mut json = false;
    let mut prom = false;
    let mut snapshot = None;
    let mut target = None;
    let mut output = None;
    let mut query = None;
    let mut tail_bytes: Option<usize> = None;
    let mut subcommand: Option<String> = None;
    let mut index = 0;

    while index < args.len() {
        let argument = &args[index];
        match argument.as_str() {
            "--help" | "-h" => {
                return Ok(Invocation {
                    command: Command::Help,
                    config_path,
                    verbose,
                })
            }
            "--version" | "-V" => {
                return Ok(Invocation {
                    command: Command::Version,
                    config_path,
                    verbose,
                })
            }
            "--config" => {
                index += 1;
                let value = args
                    .get(index)
                    .ok_or_else(|| AppError::new("--config requires a path"))?;
                config_path = PathBuf::from(value);
            }
            "--foreground" => foreground = true,
            "--dry-run" => dry_run = true,
            "--force" => force = true,
            "--json" => json = true,
            "--prom" => prom = true,
            "-v" | "--verbose" => verbose = true,
            "--snapshot" => {
                index += 1;
                let value = args
                    .get(index)
                    .ok_or_else(|| AppError::new("--snapshot requires a path"))?;
                snapshot = Some(PathBuf::from(value));
            }
            "--target" => {
                index += 1;
                let value = args
                    .get(index)
                    .ok_or_else(|| AppError::new("--target requires a path"))?;
                target = Some(PathBuf::from(value));
            }
            "--output" => {
                index += 1;
                let value = args
                    .get(index)
                    .ok_or_else(|| AppError::new("--output requires a path"))?;
                output = Some(PathBuf::from(value));
            }
            "--query" => {
                index += 1;
                let value = args
                    .get(index)
                    .ok_or_else(|| AppError::new("--query requires a filter expression"))?;
                query = Some(value.clone());
            }
            "--tail-bytes" => {
                index += 1;
                let value = args
                    .get(index)
                    .ok_or_else(|| AppError::new("--tail-bytes requires a byte count"))?;
                let parsed = value
                    .parse::<usize>()
                    .map_err(|_| AppError::new(format!("invalid --tail-bytes `{}`", value)))?;
                tail_bytes = Some(parsed);
            }
            other if other.starts_with('-') => {
                return Err(AppError::new(format!("unknown option `{}`", other)))
            }
            other => {
                if subcommand.is_some() {
                    return Err(AppError::new(format!("unexpected argument `{}`", other)));
                }
                subcommand = Some(other.to_string());
            }
        }
        index += 1;
    }

    let command = match subcommand.as_deref() {
        Some("run") => {
            reject_disallowed_flags("run", &[
                ("--dry-run", dry_run),
                ("--force", force),
                ("--json", json),
                ("--prom", prom),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--output", output.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            Command::Run { foreground }
        }
        Some("status") => {
            reject_disallowed_flags("status", &[
                ("--foreground", foreground),
                ("--dry-run", dry_run),
                ("--force", force),
                ("--prom", prom),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--output", output.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            Command::Status { json }
        }
        Some("reload") => {
            reject_disallowed_flags("reload", &[
                ("--foreground", foreground),
                ("--dry-run", dry_run),
                ("--force", force),
                ("--json", json),
                ("--prom", prom),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--output", output.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            Command::Reload
        }
        Some("cleanup") => {
            reject_disallowed_flags("cleanup", &[
                ("--foreground", foreground),
                ("--force", force),
                ("--json", json),
                ("--prom", prom),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--output", output.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            Command::Cleanup { dry_run }
        }
        Some("restore") => {
            reject_disallowed_flags("restore", &[
                ("--foreground", foreground),
                ("--dry-run", dry_run),
                ("--json", json),
                ("--prom", prom),
                ("--output", output.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            Command::Restore {
                snapshot: snapshot
                    .ok_or_else(|| AppError::new("restore requires --snapshot <PATH>"))?,
                target: target.ok_or_else(|| AppError::new("restore requires --target <DIR>"))?,
                force,
            }
        }
        Some("metrics") => {
            reject_disallowed_flags("metrics", &[
                ("--foreground", foreground),
                ("--dry-run", dry_run),
                ("--force", force),
                ("--json", json),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--output", output.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            Command::Metrics { prom }
        }
        Some("inspect") => {
            reject_disallowed_flags("inspect", &[
                ("--foreground", foreground),
                ("--dry-run", dry_run),
                ("--force", force),
                ("--json", json),
                ("--prom", prom),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--output", output.is_some()),
            ])?;
            Command::Inspect {
                query,
                tail_bytes: tail_bytes.unwrap_or(64 * 1024),
            }
        }
        Some("export") => {
            reject_disallowed_flags("export", &[
                ("--foreground", foreground),
                ("--dry-run", dry_run),
                ("--force", force),
                ("--json", json),
                ("--prom", prom),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            Command::Export {
                output: output
                    .ok_or_else(|| AppError::new("export requires --output <PATH>"))?,
            }
        }
        Some(other) => return Err(AppError::new(format!("unknown command `{}`", other))),
        None => {
            reject_disallowed_flags("opctl", &[
                ("--foreground", foreground),
                ("--dry-run", dry_run),
                ("--force", force),
                ("--json", json),
                ("--prom", prom),
                ("--snapshot", snapshot.is_some()),
                ("--target", target.is_some()),
                ("--output", output.is_some()),
                ("--query", query.is_some()),
                ("--tail-bytes", tail_bytes.is_some()),
            ])?;
            return Ok(Invocation {
                command: Command::Help,
                config_path,
                verbose,
            });
        }
    };
    Ok(Invocation {
        command,
        config_path,
        verbose,
    })
}

fn reject_disallowed_flags(command: &str, flags: &[(&str, bool)]) -> Result<(), AppError> {
    for (flag, present) in flags {
        if *present {
            return Err(AppError::new(format!(
                "option `{}` is not valid for `{}`",
                flag, command
            )));
        }
    }
    Ok(())
}

pub fn main_entry() -> Result<(), AppError> {
    let args = env::args().skip(1).collect::<Vec<_>>();
    let invocation = parse_args(args)?;
    match invocation.command {
        Command::Help => {
            print!("{}", help_text());
            Ok(())
        }
        Command::Version => {
            println!("opctl {}", VERSION);
            Ok(())
        }
        Command::Run { foreground } => {
            let config = Config::load(&invocation.config_path)?;
            if foreground {
                daemon::run_foreground(config, invocation.config_path)
            } else {
                let pid = daemon::run_background(&config)?;
                println!("opctl daemon started with pid {}", pid);
                Ok(())
            }
        }
        Command::Status { json } => {
            let config = Config::load(&invocation.config_path)?;
            match daemon::control_request(&config.socket_path, "status") {
                Ok(response) => {
                    if json {
                        println!(
                            "{{\"socket\":{},\"response\":{}}}",
                            json_string(&config.socket_path.display().to_string()),
                            json_string(response.trim())
                        );
                    } else {
                        print!("{}", response);
                    }
                    Ok(())
                }
                Err(error) => {
                    let state = daemon::status_from_files(&config.pid_path, &config.socket_path);
                    println!("{}", state);
                    if invocation.verbose {
                        eprintln!("status query failed: {}", error);
                    }
                    Ok(())
                }
            }
        }
        Command::Reload => {
            let config = Config::load(&invocation.config_path)?;
            let response = daemon::control_request(&config.socket_path, "reload")?;
            print!("{}", response);
            Ok(())
        }
        Command::Cleanup { dry_run } => {
            let config = Config::load(&invocation.config_path)?;
            let report = cleanup::run_quiet(&config.spool_dir, config.cleanup_after_secs, dry_run)?;
            println!(
                "cleanup scanned={} removed={}",
                report.scanned, report.removed
            );
            Ok(())
        }
        Command::Restore {
            snapshot,
            target,
            force,
        } => {
            let report = restore::restore(&snapshot, &target, force)?;
            println!("restored files={} bytes={}", report.files, report.bytes);
            Ok(())
        }
        Command::Metrics { prom } => {
            let config = Config::load(&invocation.config_path)?;
            let telemetry = collectors::collect_host_snapshot(&config.spool_dir, SystemTime::now());
            if prom {
                let text = prom_format::render_daemon_metrics(
                    "cli",
                    0,
                    0,
                    0,
                    0,
                    &telemetry,
                    &BTreeMap::new(),
                    &[],
                );
                print!("{}", text);
            } else {
                println!("{}", telemetry.summary_line());
            }
            Ok(())
        }
        Command::Inspect { query, tail_bytes } => {
            let config = Config::load(&invocation.config_path)?;
            let parsed_query = match query {
                Some(expr) => LogQuery::parse_expr(&expr).map_err(AppError::new)?,
                None => LogQuery::new(),
            };
            let window = log_filter::read_tail_window(&config.log_path, tail_bytes)
                .map_err(|error| AppError::from_io("read log tail window", error))?;
            let filter = LogFilter::new(parsed_query);
            let records = filter.parse_and_filter(&window);
            let excerpt = log_filter::format_excerpt(&records, 512, 32 * 1024);
            if !excerpt.is_empty() {
                println!("{}", excerpt);
            }
            Ok(())
        }
        Command::Export { output } => {
            let config = Config::load(&invocation.config_path)?;
            let now = SystemTime::now();
            let telemetry = collectors::collect_host_snapshot(&config.spool_dir, now);
            let bundle = SupportBundleBuilder::new(&config)
                .with_telemetry(&telemetry)
                .with_options(BundleOptions::default())
                .build(now);
            bundle
                .write_ndjson(&output)
                .map_err(|error| AppError::from_io("write diagnostics bundle", error))?;
            println!(
                "exported bundle sections={} path={}",
                bundle.sections.len(),
                output.display()
            );
            Ok(())
        }
    }
}

fn json_string(value: &str) -> String {
    let mut output = String::from("\"");
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            other => output.push(other),
        }
    }
    output.push('"');
    output
}
