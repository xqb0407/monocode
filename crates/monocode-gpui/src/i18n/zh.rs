//! Chinese. Keys are the app's English copy, so a missing entry degrades to
//! English rather than to a key id — the same contract as `src/shared/i18n/zh.ts`.
//!
//! One table per Settings surface, so the pages can be migrated independently;
//! `common` is consulted first, so shared terms stay in one voice.
mod agents;
mod appearance;
mod chat;
mod chrome;
mod common;
mod connections;
mod forms;
mod general;
mod keybindings;
mod mobile;
mod notifications;
mod skills;
mod workspace;

use std::collections::HashMap;

/// `common` first: an entry there wins over a page repeating it.
static TABLES: &[&[(&str, &str)]] = &[
    common::ENTRIES,
    chrome::ENTRIES,
    general::ENTRIES,
    appearance::ENTRIES,
    chat::ENTRIES,
    agents::ENTRIES,
    skills::ENTRIES,
    workspace::ENTRIES,
    notifications::ENTRIES,
    connections::ENTRIES,
    mobile::ENTRIES,
    keybindings::ENTRIES,
    forms::ENTRIES,
];

fn table() -> &'static HashMap<&'static str, &'static str> {
    static TABLE: std::sync::OnceLock<HashMap<&'static str, &'static str>> =
        std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        let mut map = HashMap::new();
        for entries in TABLES {
            for &(key, value) in *entries {
                // First table wins, which is why `common` is listed first.
                map.entry(key).or_insert(value);
            }
        }
        map
    })
}

pub(super) fn translate(key: &str) -> Option<&'static str> {
    table().get(key).copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_are_keyed_by_english_and_chinese() {
        for entries in TABLES {
            for &(key, value) in *entries {
                assert!(
                    key.chars().next().is_some_and(char::is_ascii_alphanumeric),
                    "key must be the English copy, got {key:?}"
                );
                assert!(
                    value.chars().any(|c| c as u32 > 0x2fff),
                    "{key:?} maps to text with no Chinese in it"
                );
                assert!(key.trim() != *value, "{key:?} translates to itself");
                assert!(!value.is_empty(), "{key:?} maps to nothing");
            }
        }
    }

    #[test]
    fn a_key_is_never_listed_in_two_tables() {
        // Two tables carrying the same key is how a term drifts out of the
        // common glossary; only the first one would be used anyway.
        let mut seen: HashMap<&str, usize> = HashMap::new();
        for entries in TABLES {
            for &(key, _) in *entries {
                *seen.entry(key).or_default() += 1;
            }
        }
        let doubled: Vec<&&str> = seen
            .iter()
            .filter(|(_, n)| **n > 1)
            .map(|(k, _)| *k)
            .collect();
        assert!(doubled.is_empty(), "listed by two tables: {doubled:?}");
    }

    #[test]
    fn placeholders_survive_translation() {
        for entries in TABLES {
            for &(key, value) in *entries {
                let holes = |s: &str| {
                    let mut names: Vec<&str> = Vec::new();
                    let mut rest = s;
                    while let Some(start) = rest.find('{') {
                        let Some(end) = rest[start..].find('}') else {
                            break;
                        };
                        names.push(&rest[start + 1..start + end]);
                        rest = &rest[start + end + 1..];
                    }
                    names.sort();
                    names
                };
                assert_eq!(
                    holes(key),
                    holes(value),
                    "{key:?} and its translation take different placeholders"
                );
            }
        }
    }
}
