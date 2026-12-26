use std::io;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};

use crate::error::AppError;

const SIGINT: i32 = 2;
const SIGTERM: i32 = 15;
const SIG_DFL: usize = 0;
const SIG_ERR: usize = usize::MAX;

static STOP_REQUESTED: AtomicBool = AtomicBool::new(false);
static LAST_SIGNAL: AtomicI32 = AtomicI32::new(0);
static REPEATED_SIGNAL: AtomicI32 = AtomicI32::new(0);
static INSTALLED: AtomicBool = AtomicBool::new(false);

unsafe extern "C" {
    fn signal(signum: i32, handler: usize) -> usize;
}

extern "C" fn record_signal(signal_number: i32) {
    if STOP_REQUESTED.swap(true, Ordering::SeqCst) {
        REPEATED_SIGNAL.store(signal_number, Ordering::SeqCst);
    }
    LAST_SIGNAL.store(signal_number, Ordering::SeqCst);
}

/// Install handlers for the two termination signals.  Only atomics are touched
/// inside the signal context.
pub fn install() -> Result<(), AppError> {
    if INSTALLED.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let handler = record_signal as *const () as usize;
    for signal_number in [SIGINT, SIGTERM] {
        let previous = unsafe { signal(signal_number, handler) };
        if previous == SIG_ERR {
            return Err(AppError::from_io(
                format!("install handler for signal {}", signal_number),
                io::Error::last_os_error(),
            ));
        }
    }
    Ok(())
}

pub fn triggered() -> bool {
    STOP_REQUESTED.load(Ordering::SeqCst)
}

/// True once a termination request arrived after the first one.
pub fn repeated() -> bool {
    REPEATED_SIGNAL.load(Ordering::SeqCst) != 0
}

pub fn last_signal() -> i32 {
    LAST_SIGNAL.load(Ordering::SeqCst)
}

pub fn last_signal_name() -> &'static str {
    match last_signal() {
        SIGINT => "SIGINT",
        SIGTERM => "SIGTERM",
        _ => "unknown",
    }
}

pub fn request_stop() {
    STOP_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn reset_for_test() {
    if INSTALLED.swap(false, Ordering::SeqCst) {
        for signal_number in [SIGINT, SIGTERM] {
            unsafe {
                let _ = signal(signal_number, SIG_DFL);
            }
        }
    }
    STOP_REQUESTED.store(false, Ordering::SeqCst);
    LAST_SIGNAL.store(0, Ordering::SeqCst);
    REPEATED_SIGNAL.store(0, Ordering::SeqCst);
}
