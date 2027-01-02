use super::*;

#[test]
fn native_cursor_on_desktop_loss_or_stalled_overlay() {
    assert!(!should_restore(true, HEARTBEAT, false));
    assert!(should_restore(false, Duration::ZERO, false));
    assert!(should_restore(true, TIMEOUT, false));
    assert!(!should_restore(false, TIMEOUT, true));
}
