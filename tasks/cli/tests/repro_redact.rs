use opctl::export::redact_secrets;

#[test]
fn redact_diff_prefixed_api_token_lines() {
    // Unified-diff style lines produced by render_unified_diff.
    let input = "api_token = \"old-token\"\n+api_token = \"new-token\"\n-api_token = \"gone-token\"\n";
    let out = redact_secrets(input);
    assert!(!out.contains("old-token"), "plain token leaked: {}", out);
    assert!(!out.contains("new-token"), "+ prefixed token leaked: {}", out);
    assert!(!out.contains("gone-token"), "- prefixed token leaked: {}", out);
    assert!(out.contains("[REDACTED]"), "no redaction marker: {}", out);
}
