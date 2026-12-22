//! Custom ACP servers: the generic ACP provider. Users register any
//! ACP-speaking agent (name + command + args); Monocode drives it through the
//! standard handshake with no per-vendor special cases. The persisted session
//! schema has no column for extra launch metadata, so a session carries its
//! server in its model id: `acp:<serverId>` for the server's default model,
//! `acp:<serverId>:<modelId>` for an advertised one.
use super::Kind;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{OnceLock, RwLock};

/// Model-id namespace shared by every custom server row.
pub const MODEL_PREFIX: &str = "acp:";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct CustomServer {
    /// Stable slug referenced by session model ids; renaming means re-adding.
    pub id: String,
    /// Display name; falls back to `id` when blank.
    pub label: String,
    /// Absolute path, or a name resolved through the GUI search path at launch.
    pub command: String,
    pub args: Vec<String>,
}

impl CustomServer {
    pub fn label(&self) -> &str {
        if self.label.trim().is_empty() {
            &self.id
        } else {
            &self.label
        }
    }
    fn valid(&self) -> bool {
        let slug = !self.id.is_empty()
            && self.id.len() <= 64
            && self.id.chars().all(|c| {
                c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.')
            })
            && Kind::parse(&self.id).is_none()
            && self.id != MODEL_PREFIX.trim_end_matches(':');
        slug && !self.command.trim().is_empty()
    }
    /// The model-id value a session stores for this server's advertised model
    /// (or its default when `model` is empty).
    pub fn namespaced(&self, model: Option<&str>) -> String {
        match model.filter(|m| !m.is_empty()) {
            Some(model) => format!("{MODEL_PREFIX}{}:{model}", self.id),
            None => format!("{MODEL_PREFIX}{}", self.id),
        }
    }
}

/// `acp:<id>` / `acp:<id>:<model>` → (server, advertised model). The default
/// row resolves with `None`; anything outside the namespace with `None` for
/// both so callers can fall back to the default server.
pub fn parse_model(model: &str) -> Option<(&str, Option<&str>)> {
    let rest = model.strip_prefix(MODEL_PREFIX)?;
    let (id, model) = match rest.split_once(':') {
        Some((id, model)) => (id, (!model.is_empty()).then_some(model)),
        None => (rest, None),
    };
    (!id.is_empty()).then_some((id, model))
}

static SERVERS: OnceLock<RwLock<Vec<CustomServer>>> = OnceLock::new();

fn slot() -> &'static RwLock<Vec<CustomServer>> {
    SERVERS.get_or_init(Default::default)
}

/// Replace the registry (startup and every settings save). Invalid entries
/// are dropped, not repaired. Returns whether anything changed, so a caller
/// only invalidates catalogs when a save really changed them.
pub fn set(servers: &[CustomServer]) -> bool {
    let valid = servers.iter().filter(|s| s.valid()).cloned().unique_ids();
    if let Ok(mut guard) = slot().write() {
        if *guard == valid {
            return false;
        }
        *guard = valid;
        return true;
    }
    false
}

/// A display name → a usable server id: lowercase, ASCII punctuation folded
/// to dashes, never a built-in provider's id or the generic one's own.
pub fn slug(name: &str) -> String {
    let mut id: String = name
        .trim()
        .chars()
        .flat_map(char::to_lowercase)
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .take(60)
        .collect();
    id = id.trim_matches('-').to_owned();
    if id.is_empty() || id.starts_with(|c: char| c.is_ascii_digit()) {
        id = format!("server{id}");
    }
    if Kind::parse(&id).is_some() || id == "acp" {
        id.push_str("-server");
    }
    id
}

pub fn list() -> Vec<CustomServer> {
    slot().read().map(|guard| guard.clone()).unwrap_or_default()
}

pub fn get(id: &str) -> Option<CustomServer> {
    slot().read().ok()?.iter().find(|s| s.id == id).cloned()
}

/// First configured server; new sessions default to it.
pub fn default() -> Option<CustomServer> {
    slot().read().ok()?.first().cloned()
}

/// The server a launch already resolved to, by its resolved binary.
pub fn by_command(command: &std::ffi::OsStr) -> Option<CustomServer> {
    list()
        .into_iter()
        .find(|s| resolve_command(s).as_os_str() == command)
}

/// Resolve a session's model id to its server, falling back to the default.
pub fn for_model(model: Option<&str>) -> Option<CustomServer> {
    match model.and_then(parse_model).map(|(id, _)| id) {
        Some(id) => get(id).or_else(default),
        None => default(),
    }
}

/// Absolute commands run as given; a bare name is searched on the GUI PATH
/// plus the usual user install dirs, like any discovered CLI.
pub fn resolve_command(server: &CustomServer) -> PathBuf {
    let direct = PathBuf::from(&server.command);
    if direct.is_absolute() {
        return direct;
    }
    let mut dirs: Vec<PathBuf> = Some(std::ffi::OsString::from(
        crate::scm::shell::gui_search_path(),
    ))
    .into_iter()
    .flat_map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
    .filter(|p| !p.as_os_str().is_empty())
    .collect();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        for dir in [
            ".local/bin",
            ".bun/bin",
            ".npm-global/bin",
            ".cargo/bin",
            "n/bin",
        ] {
            dirs.push(home.join(dir));
        }
        #[cfg(windows)]
        dirs.push(home.join("AppData/Roaming/npm"));
    }
    let names: Vec<String> = if cfg!(windows) {
        [
            format!("{}.cmd", server.command),
            format!("{}.exe", server.command),
            server.command.clone(),
        ]
        .into()
    } else {
        [server.command.clone()].into()
    };
    for dir in dirs {
        for name in &names {
            let candidate = dir.join(name);
            if candidate.exists() {
                return candidate;
            }
        }
    }
    direct
}

/// Point a launch at the server its model id selects. The model keeps its
/// namespace (the transport strips it where the server sees a value), so the
/// state machine can still tell one server from another.
pub fn bind_request(request: &mut super::Request) {
    if request.kind != Kind::Acp {
        return;
    }
    if let Some(server) = for_model(request.model.as_deref()) {
        request.binary = resolve_command(&server);
    }
}

trait UniqueIds: Iterator<Item = CustomServer> + Sized {
    fn unique_ids(self) -> Vec<CustomServer> {
        let mut seen = std::collections::HashSet::new();
        self.filter(|s| seen.insert(s.id.clone())).collect()
    }
}
impl<T: Iterator<Item = CustomServer>> UniqueIds for T {}

#[cfg(test)]
mod tests {
    use super::*;

    /// The registry is process-global; these cases run one at a time.
    static SERIAL: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn req(kind: Kind, model: &str) -> super::super::Request {
        super::super::Request {
            kind,
            binary: PathBuf::from("/stale"),
            cwd: "/tmp".into(),
            prompt: "Hello".into(),
            provider_id: None,
            model: Some(model.into()),
            settings: Default::default(),
        }
    }

    fn server(id: &str, command: &str) -> CustomServer {
        CustomServer {
            id: id.into(),
            label: String::new(),
            command: command.into(),
            args: vec!["--acp".into()],
        }
    }

    #[test]
    fn rejects_bad_ids_and_duplicates() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        set(&[
            server("gemini", "/x/gemini"),
            server("Gemini", "/x/other"),
            server("kova", "/x/kova"),
            server("acp", "/x/clash"),
            server("", "/x/anon"),
            server("qwen", "qwen"),
            server("qwen", "/dup"),
        ]);
        let ids: Vec<_> = list().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["gemini", "qwen"]);
    }

    #[test]
    fn model_namespace_roundtrips() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        set(&[server("gemini", "/x/gemini")]);
        let gemini = get("gemini").unwrap();
        assert_eq!(gemini.namespaced(None), "acp:gemini");
        assert_eq!(gemini.namespaced(Some("flash")), "acp:gemini:flash");
        assert_eq!(parse_model("acp:gemini"), Some(("gemini", None)));
        assert_eq!(
            parse_model("acp:gemini:flash"),
            Some(("gemini", Some("flash")))
        );
        assert_eq!(parse_model("acp:"), None);
        assert_eq!(parse_model("kimi:default"), None);
        assert_eq!(
            gemini.namespaced(None).strip_prefix(MODEL_PREFIX).is_some(),
            true
        );
        // A raw provider model never looks namespaced.
        assert_eq!(
            for_model(Some("sonnet")).map(|s| s.id),
            Some("gemini".into())
        );
    }

    #[test]
    fn unknown_server_falls_back_to_default() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        set(&[server("gemini", "/x/gemini"), server("qwen", "/x/qwen")]);
        assert_eq!(
            for_model(Some("acp:qwen:coder")).map(|s| s.id),
            Some("qwen".into())
        );
        assert_eq!(
            for_model(Some("acp:gone:model")).map(|s| s.id),
            Some("gemini".into())
        );
        assert_eq!(for_model(None).map(|s| s.id), Some("gemini".into()));
        set(&[]);
        assert_eq!(for_model(Some("acp:gemini")), None);
    }

    #[test]
    fn bind_points_the_launch_at_the_selected_server() {
        let _serial = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
        set(&[server("gemini", "/x/gemini"), server("qwen", "/x/qwen")]);
        let mut request = req(Kind::Acp, "acp:qwen:coder");
        bind_request(&mut request);
        assert_eq!(request.binary, PathBuf::from("/x/qwen"));
        assert_eq!(request.model.as_deref(), Some("acp:qwen:coder"));
        let mut request = req(Kind::Acp, "acp:gemini");
        bind_request(&mut request);
        assert_eq!(request.binary, PathBuf::from("/x/gemini"));
        // A kind that is not the generic one is left completely alone.
        let mut request = req(Kind::Kova, "acp:gemini");
        bind_request(&mut request);
        assert_eq!(request.binary, PathBuf::from("/stale"));
        set(&[]);
    }
}
