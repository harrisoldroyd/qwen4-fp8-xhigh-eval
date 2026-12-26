use std::fs;
use std::sync::Arc;
use std::thread;

use opctl::queue::JobQueue;

#[test]
fn concurrent_claimers_never_double_claim() {
    let dir = std::env::temp_dir().join("opctl-repro-queue-claim");
    let _ = fs::remove_dir_all(&dir);
    let queue = JobQueue::open(&dir.join("spool")).unwrap();
    for i in 0..20 {
        queue.enqueue(&format!("payload-{}", i)).unwrap();
    }

    let queue = Arc::new(queue);
    let mut handles = Vec::new();
    let claimed = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    for _ in 0..8 {
        let queue = Arc::clone(&queue);
        let claimed = Arc::clone(&claimed);
        handles.push(thread::spawn(move || {
            let mut local = Vec::new();
            while let Some(job) = queue.claim_next().unwrap() {
                local.push(job.id);
            }
            claimed.lock().unwrap().extend(local);
        }));
    }
    for h in handles {
        h.join().unwrap();
    }

    let claimed = claimed.lock().unwrap();
    let mut ids = claimed.clone();
    ids.sort();
    ids.dedup();
    assert_eq!(
        ids.len(),
        claimed.len(),
        "duplicate claims detected: {:?} vs {:?}",
        ids,
        claimed
    );
    assert_eq!(claimed.len(), 20, "expected all 20 jobs claimed exactly once");
    let _ = fs::remove_dir_all(&dir);
}
