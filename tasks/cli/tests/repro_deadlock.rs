use std::sync::Arc;
use std::thread;
use std::time::Duration;

use opctl::config::Config;
use opctl::daemon::RuntimeCoordinator;

#[test]
fn update_config_and_status_snapshot_do_not_deadlock() {
    let coordinator = Arc::new(RuntimeCoordinator::new(Config::default()));
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));

    let status_thread = {
        let coordinator = Arc::clone(&coordinator);
        let stop = Arc::clone(&stop);
        thread::spawn(move || {
            let mut count = 0u64;
            while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                let _ = coordinator.status_snapshot();
                count += 1;
            }
            count
        })
    };

    let mut reloads = 0u64;
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    while std::time::Instant::now() < deadline {
        let mut next = Config::default();
        next.api_url = format!("http://reload-{}", reloads);
        coordinator.update_config(next);
        reloads += 1;
    }
    stop.store(true, std::sync::atomic::Ordering::SeqCst);
    let count = status_thread.join().unwrap();
    assert!(count > 0, "status thread made no progress (deadlock?)");
    assert!(reloads > 0);
}
