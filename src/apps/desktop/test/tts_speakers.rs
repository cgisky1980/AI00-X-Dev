use super::*;

#[test]
fn missing_voice_returns_error_without_panicking() {
    assert!(select_voice(&HashMap::new(), "missing").is_err());
}

#[test]
fn lookup_preserves_id_name_and_default_fallbacks() {
    let mut voices = HashMap::new();
    let mut custom = VoiceFile::new("custom".into(), vec![], vec![1.0]);
    custom.name = Some("test".into());
    voices.insert("custom-id".into(), custom);
    assert_eq!(select_voice(&voices, "missing").unwrap().ref_text, "custom");
    voices.insert(
        "female_youth/0024".into(),
        VoiceFile::new("default".into(), vec![], vec![2.0]),
    );
    for key in ["custom-id", "test"] {
        assert_eq!(select_voice(&voices, key).unwrap().ref_text, "custom");
    }
    assert_eq!(
        select_voice(&voices, "missing").unwrap().ref_text,
        "default"
    );
}
