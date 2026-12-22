//! UI localization for the native app. Mirrors `src/shared/i18n`: English is
//! the source language, so every call site keeps its readable English copy and
//! that copy doubles as the lookup key. A Chinese entry is a table in `zh`;
//! anything missing degrades to English rather than a key id.
//!
//! The active language is a process-wide static, like the theme's tokens, so
//! `t()` stays a one-argument call inside builders that already thread `cx` for
//! other reasons. `Settings` re-renders when the preference changes because the
//! preference itself flows through `Preferences`.
mod zh;

use std::sync::atomic::{AtomicU8, Ordering};

/// A language the interface can render.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Language {
    En,
    ZhCn,
}

/// What the user picked in Settings → General → Language.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Preference {
    System,
    En,
    ZhCn,
}

impl Preference {
    /// The stored value, matching the web app's `monocode.language`.
    pub(crate) fn id(self) -> &'static str {
        match self {
            Preference::System => "system",
            Preference::En => "en",
            Preference::ZhCn => "zh-CN",
        }
    }
    fn parse(value: &str) -> Self {
        match value {
            "en" => Preference::En,
            "zh-CN" => Preference::ZhCn,
            _ => Preference::System,
        }
    }
}

/// The current UI language, as a byte for the atomic below.
static LANGUAGE: AtomicU8 = AtomicU8::new(0);
static PREFERENCE: AtomicU8 = AtomicU8::new(0);

fn encode(language: Language) -> u8 {
    match language {
        Language::En => 0,
        Language::ZhCn => 1,
    }
}

fn decode(value: u8) -> Language {
    match value {
        1 => Language::ZhCn,
        _ => Language::En,
    }
}

/// The OS language, when one of the supported ones. macOS is authoritative
/// through `AppleLanguages`; elsewhere the locale environment variables are.
fn system_language() -> Language {
    if cfg!(target_os = "macos")
        && let Some(tags) = apple_languages()
    {
        for tag in tags {
            if tag.starts_with("zh") {
                return Language::ZhCn;
            }
        }
        return Language::En;
    }
    for key in ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(value) = std::env::var(key)
            && value.to_lowercase().starts_with("zh")
        {
            return Language::ZhCn;
        }
    }
    Language::En
}

/// `NSUserDefaults`' `AppleLanguages`, e.g. `["zh-Hans-CN", "en-CN"]`.
#[cfg(target_os = "macos")]
fn apple_languages() -> Option<Vec<String>> {
    use objc2_foundation::{NSUserDefaults, ns_string};
    let defaults = NSUserDefaults::standardUserDefaults();
    let values = defaults.arrayForKey(ns_string!("AppleLanguages"))?;
    let tags = (0..values.count())
        .filter_map(|index| {
            values
                .objectAtIndex(index)
                .downcast::<objc2_foundation::NSString>()
                .ok()
        })
        .map(|tag| tag.to_string())
        .collect::<Vec<_>>();
    (!tags.is_empty()).then_some(tags)
}

#[cfg(not(target_os = "macos"))]
fn apple_languages() -> Option<Vec<String>> {
    None
}

/// Apply the stored preference. Called whenever `Preferences` load or change;
/// safe to call repeatedly.
pub(crate) fn configure(preference: &str) {
    let preference = Preference::parse(preference);
    PREFERENCE.store(match preference {
        Preference::System => 0,
        Preference::En => 1,
        Preference::ZhCn => 2,
    }, Ordering::Relaxed);
    let language = match preference {
        Preference::System => system_language(),
        Preference::En => Language::En,
        Preference::ZhCn => Language::ZhCn,
    };
    LANGUAGE.store(encode(language), Ordering::Relaxed);
}

pub(crate) fn language() -> Language {
    decode(LANGUAGE.load(Ordering::Relaxed))
}

/// The stored preference, for the Settings control.
pub(crate) fn preference() -> Preference {
    match PREFERENCE.load(Ordering::Relaxed) {
        1 => Preference::En,
        2 => Preference::ZhCn,
        _ => Preference::System,
    }
}

/// Translate English source copy into the current language.
pub(crate) fn t(key: &str) -> String {
    if language() == Language::ZhCn {
        zh::translate(key).unwrap_or(key).to_owned()
    } else {
        key.to_owned()
    }
}

/// Translate with `{name}` placeholders filled, like the web app's `t(key, params)`.
pub(crate) fn tf(key: &str, params: &[(&str, String)]) -> String {
    let template = t(key);
    if params.is_empty() {
        return template;
    }
    let mut out = String::with_capacity(template.len());
    let mut rest = template.as_str();
    while let Some(start) = rest.find('{') {
        out.push_str(&rest[..start]);
        let tail = &rest[start + 1..];
        match tail.find('}') {
            Some(end) => {
                let name = &tail[..end];
                match params.iter().find(|(key, _)| *key == name) {
                    Some((_, value)) => out.push_str(value),
                    // Unknown placeholder: keep it for the next pass to read.
                    None => {
                        out.push('{');
                        out.push_str(name);
                        out.push('}');
                    }
                }
                rest = &tail[end + 1..];
            }
            None => {
                out.push('{');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_entries_fall_back_to_the_english_source() {
        configure("zh-CN");
        assert_eq!(language(), Language::ZhCn);
        assert_eq!(t("A string nobody translated"), "A string nobody translated");
        configure("en");
        assert_eq!(language(), Language::En);
    }

    #[test]
    fn preference_round_trips_and_system_resolves_to_a_supported_language() {
        configure("zh-CN");
        assert_eq!(preference(), Preference::ZhCn);
        configure("bogus");
        assert_eq!(preference(), Preference::System);
        assert!(matches!(language(), Language::En | Language::ZhCn));
        configure("en");
    }

    #[test]
    fn placeholders_fill_and_unknown_ones_survive() {
        configure("en");
        assert_eq!(
            tf("{count} of {total} done", &[("count", "2".into()), ("total", "7".into())]),
            "2 of 7 done"
        );
        assert_eq!(tf("Keep {kept} as {kept}", &[("kept", "x".into())]), "Keep x as x");
        assert_eq!(tf("No braces", &[]), "No braces");
        assert_eq!(tf("Unfinished {", &[("a", "1".into())]), "Unfinished {");
    }
}
