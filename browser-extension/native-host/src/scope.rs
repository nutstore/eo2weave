//! Scope management — maps opaque `scope_id` strings to real filesystem paths.
//!
//! Security model:
//!   - The web page / Agent NEVER sees real disk paths — only `scope_id`.
//!   - Real path mapping lives in `~/.creatorweave/native-host-scopes.json`.
//!   - Defense layers:
//!     1. Extension-side trusted-sender gate: only the EO2Weave web app
//!        origins and the extension's own pages may issue `native_host_call`
//!        (no per-action allowlist — the host's dispatch is authoritative)
//!     2. Web tool layer rejects absolute paths
//!     3. Host-side canonicalize + starts_with (this module)
//!     4. Search results re-validated against scope

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// On-disk format for the scopes file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScopeRecord {
    pub scope_id: String,
    pub path: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScopesFile {
    pub scopes: Vec<ScopeRecord>,
}

/// Get the path to the scopes file: `~/.creatorweave/native-host-scopes.json`
pub fn scopes_file_path() -> PathBuf {
    let home = dirs_home();
    home.join(".creatorweave").join("native-host-scopes.json")
}

/// Best-effort home directory resolution.
/// Public so other modules (e.g. execpolicy) can locate `~/.creatorweave/`.
pub fn dirs_home() -> PathBuf {
    // Prefer $HOME on Unix
    if let Ok(home) = std::env::var("HOME") {
        if !home.is_empty() {
            return PathBuf::from(home);
        }
    }
    // Fallback: USERPROFILE on Windows
    if let Ok(home) = std::env::var("USERPROFILE") {
        if !home.is_empty() {
            return PathBuf::from(home);
        }
    }
    // Last resort
    PathBuf::from(".")
}

/// Load all scopes from the scopes file.
/// Returns empty list if the file doesn't exist yet.
pub fn load_scopes() -> ScopesFile {
    let path = scopes_file_path();
    match fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_default(),
        Err(_) => ScopesFile::default(),
    }
}

/// Save scopes to the scopes file, creating parent dirs if needed.
pub fn save_scopes(scopes: &ScopesFile) -> io::Result<()> {
    let path = scopes_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(scopes)?;
    fs::write(&path, json)?;
    Ok(())
}

/// Add a new scope and return its generated `scope_id`.
pub fn add_scope(path: &Path, display_name: &str) -> io::Result<String> {
    let mut scopes = load_scopes();

    // Check if this path is already scoped (return existing id)
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    for record in &scopes.scopes {
        if let Ok(existing) = PathBuf::from(&record.path).canonicalize() {
            if existing == canonical {
                return Ok(record.scope_id.clone());
            }
        }
    }

    let scope_id = format!("scope_{}", rand_id());
    scopes.scopes.push(ScopeRecord {
        scope_id: scope_id.clone(),
        path: path.to_string_lossy().into_owned(),
        display_name: display_name.to_string(),
    });
    save_scopes(&scopes)?;
    Ok(scope_id)
}

/// Remove a scope by `scope_id`.
pub fn remove_scope(scope_id: &str) -> io::Result<bool> {
    let mut scopes = load_scopes();
    let before = scopes.scopes.len();
    scopes.scopes.retain(|s| s.scope_id != scope_id);
    let removed = scopes.scopes.len() < before;
    if removed {
        save_scopes(&scopes)?;
    }
    Ok(removed)
}

/// Look up the real path for a `scope_id`.
pub fn resolve_scope_path(scope_id: &str) -> Option<PathBuf> {
    let scopes = load_scopes();
    scopes
        .scopes
        .iter()
        .find(|s| s.scope_id == scope_id)
        .map(|s| PathBuf::from(&s.path))
}

/// **Core security function**: resolve `scope_id` + `relative_path` to a safe
/// absolute path, rejecting path traversal attempts.
///
/// Returns `Ok(path)` if the resolved path is inside the scope root,
/// or `Err(message)` if traversal is detected.
pub fn resolve_safe_relative(scope_id: &str, relative_path: &str) -> Result<PathBuf, String> {
    let root =
        resolve_scope_path(scope_id).ok_or_else(|| format!("unknown scope_id: {scope_id}"))?;

    // Canonicalize the root (resolves symlinks, removes .. and .)
    let canonical_root = root
        .canonicalize()
        .map_err(|e| format!("cannot canonicalize scope root {:?}: {e}", root))?;

    // Join root + relative path
    let joined = canonical_root.join(relative_path);

    // Canonicalize the joined path (may not exist yet for writes — canonicalize parent instead)
    // For safety, we check that the path does NOT escape the root via ..
    let normalized = normalize_path(&joined);

    // Verify the normalized path starts with the canonical root
    if !normalized.starts_with(&canonical_root) {
        return Err(format!(
            "path traversal detected: {:?} is outside scope root {:?}",
            normalized, canonical_root
        ));
    }

    // Windows: canonicalize() returns a verbatim path (\\?\G:\...). cmd.exe
    // (.cmd/.bat shims like pnpm) does NOT understand the \\?\ prefix — it
    // treats it as a UNC path, refuses it as cwd, and silently falls back to
    // C:\Windows, breaking every spawned pnpm/npm script. Strip the prefix
    // before returning (the security check above already ran on the
    // canonical form, so this is purely cosmetic for consumers).
    #[cfg(windows)]
    let normalized = strip_verbatim_prefix(normalized);

    Ok(normalized)
}

/// Resolve an **existing** target inside a scope, for actions that hand the
/// path to the OS (reveal in file manager / open terminal).
///
/// `resolve_safe_relative` canonicalizes only the scope root — write targets
/// may not exist yet — so a symlink *inside* the scope that points outside
/// would pass its lexical check. These actions always target something that
/// exists, so canonicalize the target as well and re-check containment.
pub fn resolve_existing_path(scope_id: &str, relative_path: &str) -> Result<PathBuf, String> {
    let root =
        resolve_scope_path(scope_id).ok_or_else(|| format!("unknown scope_id: {scope_id}"))?;

    let canonical_root = root
        .canonicalize()
        .map_err(|e| format!("cannot canonicalize scope root {:?}: {e}", root))?;

    let candidate = resolve_safe_relative(scope_id, relative_path)?;
    let real = candidate
        .canonicalize()
        .map_err(|e| format!("cannot canonicalize target {:?}: {e}", candidate))?;

    if !real.starts_with(&canonical_root) {
        return Err(format!(
            "path traversal detected: {:?} is outside scope root {:?}",
            real, canonical_root
        ));
    }

    #[cfg(windows)]
    let real = strip_verbatim_prefix(real);

    Ok(real)
}

/// Remove the Windows verbatim/UNC-device prefixes (`\\?\`, `\\.\`) from a
/// path so legacy consumers (cmd.exe, some CLIs) can use it as a cwd.
#[cfg(windows)]
fn strip_verbatim_prefix(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    let stripped = if let Some(rest) = s.strip_prefix("\\\\?\\UNC\\") {
        format!("\\\\{rest}") // \\?\UNC\server\share → \\server\share
    } else if let Some(rest) = s.strip_prefix("\\\\?\\") {
        rest.to_string() // \\?\C:\... → C:\...
    } else if let Some(rest) = s.strip_prefix("\\\\.\\") {
        rest.to_string() // \\.\C:\... → C:\... (rare)
    } else {
        s.into_owned()
    };
    PathBuf::from(stripped)
}

/// Normalize a path without requiring it to exist on disk.
/// Resolves `.` and `..` components lexically.
///
/// `..` at the root level is a no-op (cannot escape past root).
fn normalize_path(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for component in path.components() {
        use std::path::Component;
        match component {
            Component::ParentDir => {
                // Only pop if the last component is a normal name
                // (never pop past RootDir or Prefix).
                let last_is_normal = result
                    .components()
                    .next_back()
                    .map_or(false, |c| matches!(c, Component::Normal(_)));
                if last_is_normal {
                    result.pop();
                }
                // If last is RootDir or empty, `..` is a no-op (stay at root).
            }
            Component::CurDir => {} // skip "."
            other => result.push(other.as_os_str()),
        }
    }
    result
}

/// Generate a short random ID (no external dep needed).
fn rand_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    format!("{pid:x}{nanos:08x}")
}

#[cfg(test)]
mod tests {
    use std::sync::{Mutex, MutexGuard};

    use super::*;

    #[test]
    fn normalize_resolves_dotdot() {
        let p = normalize_path(&PathBuf::from("/a/b/../c"));
        assert_eq!(p, PathBuf::from("/a/c"));
    }

    #[test]
    fn normalize_resolves_dot() {
        let p = normalize_path(&PathBuf::from("/a/./b"));
        assert_eq!(p, PathBuf::from("/a/b"));
    }

    #[test]
    fn normalize_dotdot_at_root_is_noop() {
        // /a/../../etc resolves to /etc — correct lexical normalization.
        // `..` at filesystem root `/` is a no-op (can't go above `/`).
        // Scope containment is enforced separately by resolve_safe_relative()
        // via canonicalize + starts_with(scope_root), NOT by normalize_path.
        let p = normalize_path(&PathBuf::from("/a/../../etc/passwd"));
        assert_eq!(p, PathBuf::from("/etc/passwd"));
    }

    #[test]
    fn normalize_dotdot_cannot_go_above_root() {
        // Repeated `..` at root stays at root, doesn't produce nonsense.
        let p = normalize_path(&PathBuf::from("/../../../.."));
        assert_eq!(p, PathBuf::from("/"));
    }

    // ── resolve_existing_path containment tests ───────────────────────────
    //
    // resolve_scope_path() reads the real on-disk scopes file, so these tests
    // install a temporary scope record and must (a) run one at a time and
    // (b) restore whatever the file held before — the user's real scope table
    // must survive a test run untouched, even on panic.

    static SCOPES_FILE_LOCK: Mutex<()> = Mutex::new(());

    /// Backs up the real scopes file, swaps in a table with a single test
    /// scope, and restores the original content (or deletes the file) on drop.
    struct ScopedScopesFile {
        _lock: MutexGuard<'static, ()>,
        path: PathBuf,
        backup: Option<String>,
    }

    impl ScopedScopesFile {
        fn with_scope(scope_id: &str, path: &Path) -> Self {
            let lock = SCOPES_FILE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let file_path = scopes_file_path();
            let backup = fs::read_to_string(&file_path).ok();
            let scopes = ScopesFile {
                scopes: vec![ScopeRecord {
                    scope_id: scope_id.to_string(),
                    path: path.to_string_lossy().into_owned(),
                    display_name: "test scope".into(),
                }],
            };
            save_scopes(&scopes).expect("write test scopes file");
            Self {
                _lock: lock,
                path: file_path,
                backup,
            }
        }
    }

    impl Drop for ScopedScopesFile {
        fn drop(&mut self) {
            match &self.backup {
                Some(content) => {
                    let _ = fs::write(&self.path, content);
                }
                None => {
                    let _ = fs::remove_file(&self.path);
                }
            }
        }
    }

    /// Self-cleaning temp directory (std-only — the crate has no dev-deps).
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            use std::sync::atomic::{AtomicUsize, Ordering};
            static COUNTER: AtomicUsize = AtomicUsize::new(0);
            let n = COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "cw-native-host-containment-{}-{n}-{label}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            TempDir(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn write_scope_file(root: &Path, name: &str) -> PathBuf {
        let file = root.join(name);
        fs::write(&file, "x").expect("write file");
        file
    }

    #[test]
    fn dotdot_traversal_escaping_the_scope_is_rejected() {
        let tmp = TempDir::new("traversal");
        let scope_root = tmp.path().join("scope");
        let outside = tmp.path().join("outside");
        fs::create_dir_all(&scope_root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        // The escape target exists: if containment failed, canonicalize would
        // succeed and hand back a real outside path.
        write_scope_file(&outside, "secret.txt");
        let inside = write_scope_file(&scope_root, "inside.txt");
        let _guard = ScopedScopesFile::with_scope("scope_tt", &scope_root);

        let err = resolve_existing_path("scope_tt", "../outside/secret.txt").unwrap_err();
        assert!(
            err.contains("outside scope root") || err.contains("traversal"),
            "unexpected error: {err}"
        );
        // Sanity: a sibling inside the scope still resolves.
        let ok = resolve_existing_path("scope_tt", "inside.txt").unwrap();
        assert_eq!(ok, inside.canonicalize().unwrap());
    }

    #[test]
    fn absolute_relative_path_is_rejected() {
        let tmp = TempDir::new("absolute");
        let scope_root = tmp.path().join("scope");
        let outside = tmp.path().join("outside");
        fs::create_dir_all(&scope_root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        // Exists, so the target would canonicalize fine — only the
        // starts_with re-check can catch `Path::join` replacing the base.
        let outside_file = write_scope_file(&outside, "secret.txt");
        let _guard = ScopedScopesFile::with_scope("scope_ta", &scope_root);

        let err = resolve_existing_path("scope_ta", &outside_file.to_string_lossy()).unwrap_err();
        assert!(
            err.contains("outside scope root") || err.contains("traversal"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn empty_relative_path_resolves_to_the_scope_root() {
        let tmp = TempDir::new("root");
        let scope_root = tmp.path().join("scope");
        fs::create_dir_all(&scope_root).unwrap();
        write_scope_file(&scope_root, "inside.txt");
        let _guard = ScopedScopesFile::with_scope("scope_tr", &scope_root);

        let resolved = resolve_existing_path("scope_tr", "").unwrap();
        assert_eq!(resolved, scope_root.canonicalize().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn symlink_inside_scope_pointing_outside_is_rejected() {
        let tmp = TempDir::new("symlink-out");
        let scope_root = tmp.path().join("scope");
        let outside = tmp.path().join("outside");
        fs::create_dir_all(&scope_root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let secret = write_scope_file(&outside, "secret.txt");
        std::os::unix::fs::symlink(&secret, scope_root.join("link.txt")).expect("create symlink");
        let _guard = ScopedScopesFile::with_scope("scope_tso", &scope_root);

        // Lexically `link.txt` is inside the scope (resolve_safe_relative
        // passes); only the canonicalize-both-ends re-check can reject it.
        let err = resolve_existing_path("scope_tso", "link.txt").unwrap_err();
        assert!(
            err.contains("outside scope root"),
            "unexpected error: {err}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlink_inside_scope_pointing_inside_still_resolves() {
        let tmp = TempDir::new("symlink-in");
        let scope_root = tmp.path().join("scope");
        fs::create_dir_all(&scope_root).unwrap();
        let real = write_scope_file(&scope_root, "real.txt");
        std::os::unix::fs::symlink(&real, scope_root.join("link.txt")).expect("create symlink");
        let _guard = ScopedScopesFile::with_scope("scope_tsi", &scope_root);

        let resolved = resolve_existing_path("scope_tsi", "link.txt").unwrap();
        assert_eq!(resolved, real.canonicalize().unwrap());
    }
}
