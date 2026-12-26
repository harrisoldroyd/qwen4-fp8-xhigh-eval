use opctl::registry::WorkRegistry;

#[test]
fn audit_log_is_bounded() {
    let registry = WorkRegistry::new();
    // The old registry pushed one audit line per completion and never trimmed,
    // growing without bound in a long-running daemon.
    for i in 0..5000 {
        registry.record_completion(&format!("job-{}", i));
    }
    let entries = registry.audit_entries();
    assert!(
        entries.len() <= 1024,
        "audit log unbounded: {} entries",
        entries.len()
    );
    assert!(!entries.is_empty(), "audit log should retain recent entries");
}
