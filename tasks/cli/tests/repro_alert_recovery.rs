use std::collections::BTreeMap;
use opctl::processors::alert_rules::{parse_rules, AlertEvaluator, AlertState};

#[test]
fn firing_alert_recovers_when_metric_disappears() {
    let rules =
        parse_rules("spool_backlog: spool_pending > 0 for 0s cooldown 0s severity=warning\n").unwrap();
    let mut evaluator = AlertEvaluator::new(rules);

    let mut samples = BTreeMap::new();
    samples.insert("spool_pending".to_string(), 5.0);
    let transitions = evaluator.evaluate_at(100, &samples);
    assert_eq!(transitions.len(), 1, "expected one transition to firing");
    assert!(matches!(transitions[0].to, AlertState::Firing));

    // Metric disappears from samples entirely (collector dropped it).
    let empty: BTreeMap<String, f64> = BTreeMap::new();
    let transitions = evaluator.evaluate_at(200, &empty);
    // The old code skipped the rule entirely, leaving the alert Firing forever.
    assert!(
        transitions.iter().any(|t| matches!(t.to, AlertState::Normal)),
        "alert never recovered when metric vanished: {:?}",
        transitions
    );
    assert!(
        evaluator.active_alerts().is_empty(),
        "active alerts should be empty after recovery"
    );
}
