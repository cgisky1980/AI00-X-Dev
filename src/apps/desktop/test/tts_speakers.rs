use super::*;

#[test]
fn speakers_for_engine_prefers_requested_engine() {
    let root = std::env::temp_dir().join(format!(
        "ai00-x-tts-engine-test-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(root.join("mili")).unwrap();
    std::fs::write(
        root.join("mili/mili-tts-zh-en-v0.3.0-trunk-pn1p0-q8_0.gguf"),
        b"trunk",
    )
    .unwrap();
    let mili = speakers_for_engine(&root, "mili");
    assert_eq!(mili.len(), 3);
    assert_eq!(mili[0].id, "female_youth/suqing");
    // qwen 未安装 preset_speakers 时返回空列表，而不是误用 mili 音色。
    assert!(speakers_for_engine(&root, "qwen").is_empty());
    // 未知/缺省偏好沿用 mili 列表。
    assert_eq!(speakers_for_engine(&root, "").len(), 3);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn missing_voice_returns_error_without_panicking() {
    assert!(select_voice(&HashMap::new(), "missing", DEFAULT_SPEAKER_ID).is_err());
}

#[test]
fn lookup_preserves_id_name_and_default_fallbacks() {
    let mut voices = HashMap::new();
    let mut custom = VoiceFile::new("custom".into(), vec![], vec![1.0]);
    custom.name = Some("test".into());
    voices.insert("custom-id".into(), custom);
    assert_eq!(
        select_voice(&voices, "missing", DEFAULT_SPEAKER_ID)
            .unwrap()
            .ref_text,
        "custom"
    );
    voices.insert(
        "female_youth/0024".into(),
        VoiceFile::new("default".into(), vec![], vec![2.0]),
    );
    for key in ["custom-id", "test"] {
        assert_eq!(
            select_voice(&voices, key, DEFAULT_SPEAKER_ID)
                .unwrap()
                .ref_text,
            "custom"
        );
    }
    assert_eq!(
        select_voice(&voices, "missing", DEFAULT_SPEAKER_ID)
            .unwrap()
            .ref_text,
        "default"
    );
    // With a mili-style default id, old preset speaker ids fall back to it.
    voices.remove("female_youth/0024");
    voices.insert(
        "female_youth/suqing".into(),
        VoiceFile::new("mili".into(), vec![], vec![]),
    );
    assert_eq!(
        select_voice(&voices, "female_youth/0024", "female_youth/suqing")
            .unwrap()
            .ref_text,
        "mili"
    );
    assert_eq!(
        select_voice(&voices, "unknown/preset", "female_youth/suqing")
            .unwrap()
            .ref_text,
        "mili"
    );
}
