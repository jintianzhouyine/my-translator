//! Redact a displayed error before adding it to a shareable diagnostic log.
use crate::settings::Settings;
use regex::{Captures, Regex};
use std::sync::LazyLock;

const MASK: &str = "[redacted]";

// Everything after one of these markers can be private, including spaces, additional
// cookie pairs, or a nested body. A malformed body must be as safe as valid JSON.
static PRIVATE_TAIL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)
        \{ | \[\s* [\["'\{0-9-] | <(?:!doctype|[a-z]+[\s>/])
        | (?:[a-z][a-z0-9+.\-]*://|data:[a-z]+/|base64,)
        | (?:[a-z]:[/\\]|\\\\|(?:^|[\s=(:："“‘'（])(?:~?/|\.\.?[/\\]))
        | \b(?:authorization|(?:set-)?cookie|(?:[a-z][\w]*[_-])*api[_\s-]?key|apikey
            |(?:access|refresh|id|auth)[_\s-]?token|token|session[_-]?id|password|passwd|secret
            |(?:request|response)[_\s-]?(?:body|payload)|body|payload|headers?|prompt|transcript
            |(?:source|input|output)[_\s-]?text|text|content|input|audio|pcm
            ) ["']? \s* [=:：]
        | (?:^|[\s=:：,，;；(（])(?:密钥|令牌|密码|请求体|请求正文|响应正文|字幕|原文|译文|音频数据)
            ["']? \s* [=:：]
        | \b(?:bearer|basic)\s+\S | \b(?:api[\s_-]?key|token)\s+(?:provided\s*)?:\s*
    "#,
    )
    .unwrap()
});

// Quoted provider values may echo the user's input. Keep a few protocol statuses
// which are themselves the explanation for Qwen's "response incomplete" error.
static QUOTED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?:"(?:\\.|[^"\\])*(?:"|\\?$)|\B'(?:\\.|[^'\\])*(?:'|\\?$)|`[^`]*(?:`|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$))"#)
        .unwrap()
});

// Catch common bare credentials, JWTs, UUIDs, encoded audio, and email addresses
// even when a provider omits the field name.
static PRIVATE_TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)
        (?:sk[-_]|AIza|AKIA|gh[pousr]_)[a-z0-9_\-]+
        | eyJ[a-z0-9_\-]+\.[a-z0-9_\-]+(?:\.[a-z0-9_\-]*)?
        | [a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}
        | \b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b
        | (?:\b[0-9]{1,3}\.){3}[0-9]{1,3}\b
        | \b[0-9a-f]{32,}\b | [a-z0-9_+/=\-]{48,}
    ",
    )
    .unwrap()
});

// File and device failures often put the OS error code after a private path.
static TRAILING_CODE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)[（(](?:os error|error code|code|errno|HRESULT|HTTP|WebSocket)\s*[:=]?\s*(?:0x[0-9a-f]{1,8}|[0-9]{1,5})[)）]$").unwrap()
});

pub(super) fn redact(raw: &str, settings: &Settings) -> String {
    // Omitting an oversized value avoids slicing through a credential.
    if raw.len() > 65536 {
        return "错误详情过长，已省略".into();
    }
    let mut text = raw.to_owned();
    let mut sensitive = [
        settings.soniox_api_key.as_str(),
        settings.openai_api_key.as_str(),
        settings.qwen_api_key.as_str(),
        settings.elevenlabs_api_key.as_str(),
        settings.google_tts_api_key.as_str(),
        settings.google_free_api_key.as_str(),
        option_env!("GOOGLE_FREE_TTS_KEY").unwrap_or_default(),
        settings.tiktok_session_id.as_str(),
        settings.qwen_workspace_id.as_str(),
        settings.qwen_microphone_device.as_str(),
        settings.qwen_system_device.as_str(),
        settings.qwen_output_device.as_str(),
        settings.local_tts_models_dir.as_str(),
    ];
    // A shorter configured key can be a prefix of a longer one.
    sensitive.sort_by_key(|value| std::cmp::Reverse(value.trim().len()));
    for value in sensitive
        .iter()
        .map(|value| value.trim())
        .filter(|v| !v.is_empty())
    {
        text = text.replace(value, MASK);
    }

    let line = text
        .split(['\r', '\n', '\u{85}', '\u{2028}', '\u{2029}'])
        .next()
        .unwrap_or_default();
    let mut line: String = line.chars().map(|c| {
        if c.is_control() || matches!(c, '\u{200e}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') { ' ' } else { c }
    }).collect();
    if let Some(marker) = PRIVATE_TAIL.find(&line) {
        let code = TRAILING_CODE
            .find(&line[marker.end()..])
            .map(|m| m.as_str().to_owned());
        let prefix = if marker.as_str().ends_with([':', '：', '=']) {
            marker.end()
        } else {
            // The path matcher consumes its leading delimiter ("open /private/...").
            let separator = marker
                .as_str()
                .chars()
                .next()
                .filter(|c| c.is_whitespace() || "=:(：（".contains(*c));
            marker.start() + separator.map_or(0, char::len_utf8)
        };
        line.truncate(prefix);
        line.push_str(MASK);
        if let Some(code) = code {
            line.push(' ');
            line.push_str(&code);
        }
    }
    let line = QUOTED.replace_all(&line, |m: &Captures<'_>| match &m[0] {
        "\"failed\"" | "\"cancelled\"" | "\"incomplete\"" | "\"in_progress\"" => m[0].to_owned(),
        _ => MASK.to_owned(),
    });
    let line = PRIVATE_TOKEN.replace_all(&line, MASK);
    let mut chars = line.trim().chars();
    let mut result: String = chars.by_ref().take(512).collect();
    if chars.next().is_some() {
        result.push('…');
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_error_codes_and_actions() {
        for message in [
            "对方字幕：Qwen 响应未完成（incomplete）",
            "对方字幕：音频采集失败：system 音频设备错误：Device unavailable",
            "对方字幕：音频采集失败：system 音频设备错误：AUDCLNT_E_DEVICE_INVALIDATED (0x88890004)",
            "对方字幕：Qwen 翻译响应未完成：\"failed\"",
            "WebSocket 1006 connection lost (os error 54)",
            "请先在设置中填写 Qwen（百炼）API 密钥。",
        ] {
            assert_eq!(redact(message, &Settings::default()), message);
        }
    }

    #[test]
    fn keeps_the_name_of_a_redacted_field_and_the_os_error_after_a_private_path() {
        let settings = Settings::default();
        assert_eq!(
            redact("401 invalid API key: a short key", &settings),
            "401 invalid API key:[redacted]"
        );
        assert_eq!(
            redact(
                "Unable to open /Users/example/Private Meeting.wav (os error 13)",
                &settings
            ),
            "Unable to open [redacted] (os error 13)"
        );
    }

    #[test]
    fn strips_secrets_paths_and_payloads_from_the_persisted_message() {
        let settings = Settings {
            openai_api_key: "custom value".into(),
            qwen_api_key: "custom value-extended".into(),
            tiktok_session_id: "shortCookie".into(),
            qwen_microphone_device: "Private Device".into(),
            ..Default::default()
        };
        for (message, private) in [
            (
                "E101: custom value-extended shortCookie Private Device",
                "extended",
            ),
            ("E101: incorrect credential custom value", "custom value"),
            ("E101: shortCookie", "shortCookie"),
            ("E101: Private Device", "Private Device"),
            ("E101: Authorization: Bearer short", "short"),
            ("E101: Cookie: flag=ok; private=very secret", "secret"),
            ("E101: apiKey=short", "short"),
            ("E101: sk-example-secret", "example"),
            ("E101: request body: my private spoken words", "private"),
            ("E101: {\"error\":{\"audio\":\"private\"}}", "private"),
            ("E101: text=private transcript", "private"),
            ("E101: disallowed 'private utterance'", "private"),
            (r#"E101: invalid "label \" private \" text""#, "private"),
            ("E101: private@example.org", "private"),
            ("E101: wss://private.example/api?sig=value", "private"),
            ("E101: /Users/private name/voice.wav", "voice"),
            (r"E101: C:\Users\private name\voice.wav", "voice"),
            (r"E101: \\host\private share\voice.wav", "voice"),
            ("E101: another line\r\n[ERROR] private", "private"),
            ("E101: X\u{2028}私人音频", "私人"),
        ] {
            let result = redact(message, &settings);
            assert!(result.starts_with("E101"), "{result}");
            assert!(!result.contains(private), "{result}");
            assert!(!result.contains(['\r', '\n']));
        }
        assert_eq!(redact(&"密".repeat(600), &settings).chars().count(), 513);
        assert!(!redact(&"private".repeat(10000), &settings).contains("private"));
    }
}
