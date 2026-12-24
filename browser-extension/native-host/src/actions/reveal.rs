//! `reveal_path` / `open_terminal` — hand an authorized scope directory to the
//! OS file manager or a terminal emulator.
//!
//! Security: a request never carries an absolute path or a command — only
//! `scope_id` (+ optional `relative_path`, defaulting to the scope root),
//! resolved through `scope::resolve_existing_path`, which canonicalizes the
//! target and re-checks containment so a symlink inside the scope cannot point
//! the launcher outside it. Launching is argv-only
//! (`Command::new(program).args(...)`) — never a shell string.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{json, Value};

use crate::scope;

/// What the OS should show for an authorized path.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Target {
    FileManager,
    Terminal,
}

/// Resolve `scope_id` + optional `relative_path` (defaults to the scope root)
/// to an existing, containment-checked absolute path.
fn resolve_request_path(request: &Value) -> Result<PathBuf, Value> {
    let scope_id = request
        .get("scope_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| json!({ "ok": false, "error": "missing scope_id" }))?;

    let relative_path = request
        .get("relative_path")
        .map(|v| {
            v.as_str()
                .map(str::to_string)
                .ok_or_else(|| json!({ "ok": false, "error": "relative_path must be a string" }))
        })
        .transpose()?
        .unwrap_or_default();

    scope::resolve_existing_path(scope_id, &relative_path)
        .map_err(|e| json!({ "ok": false, "error": e }))
}

/// Spawn `program` with `args` in `cwd`, detached from this host process.
///
/// The Native Messaging host is one-shot: it exits right after replying, so
/// the child gets its own process group (otherwise tearing down the host takes
/// the Finder window / terminal down with it) and is reaped on a helper thread
/// so no zombie is left behind. No console-hiding flag here — these launches
/// exist precisely to put a window on screen.
fn spawn_detached(program: &str, args: &[String], cwd: &Path) -> Result<(), String> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(crate::win::CREATE_NEW_PROCESS_GROUP);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("failed to launch {program}: {e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

// ── Per-platform argv (pure, unit-testable) ───────────────────────────────

/// True when the leaf name of `path` contains a comma. Only consumed by the
/// Windows Explorer argv, but kept non-gated (and referenced from a test on
/// every platform) so the decision is unit-testable everywhere.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn leaf_name_has_comma(path: &Path) -> bool {
    path.file_name()
        .map(|name| name.to_string_lossy().contains(','))
        .unwrap_or(false)
}

/// Which program + arguments show `path` in `target` on this platform.
///
/// `is_dir` distinguishes a folder from a file: every platform's "reveal"
/// differs (a plain `open <file>` would launch the file's default app instead
/// of showing it in the file manager).
///
/// Kept free of I/O so the argv contract (path is its own argument element,
/// never interpolated into a command string) can be asserted in tests.
#[cfg(target_os = "macos")]
fn launch_command(
    target: Target,
    path: &Path,
    is_dir: bool,
) -> Result<(String, Vec<String>), String> {
    let p = path.to_string_lossy().into_owned();
    Ok(match target {
        // `open <dir>` opens the folder itself in Finder; `open -R <file>`
        // reveals (selects) the file in its parent folder without opening it.
        Target::FileManager => {
            if is_dir {
                ("open".to_string(), vec![p])
            } else {
                ("open".to_string(), vec!["-R".to_string(), p])
            }
        }
        Target::Terminal => (
            "open".to_string(),
            vec!["-a".to_string(), "Terminal".to_string(), p],
        ),
    })
}

#[cfg(target_os = "windows")]
fn launch_command(
    target: Target,
    path: &Path,
    is_dir: bool,
) -> Result<(String, Vec<String>), String> {
    let p = path.to_string_lossy().into_owned();
    Ok(match target {
        // explorer.exe opens the directory itself; for a file, `/select,<path>`
        // opens the parent folder with the file selected. Its exit code is
        // unreliably 0/1, so only spawn success is checked.
        //
        // `/select,` takes one comma-separated argument, so a file whose name
        // contains a comma ("report,v2.md") makes Explorer reveal the wrong
        // target. Fall back to opening the parent folder — still a single
        // argv element, so there is no injection surface either way.
        Target::FileManager => {
            if is_dir {
                ("explorer.exe".to_string(), vec![p])
            } else if leaf_name_has_comma(path) {
                let parent = path
                    .parent()
                    .map(|d| d.to_string_lossy().into_owned())
                    .unwrap_or(p);
                ("explorer.exe".to_string(), vec![parent])
            } else {
                ("explorer.exe".to_string(), vec![format!("/select,{p}")])
            }
        }
        Target::Terminal => {
            // Windows Terminal when present on PATH (`wt.exe -d <dir>`), else a
            // plain console window started in the folder via `start`. The dir
            // travels as `current_dir`, never inside the cmd string.
            let wt = crate::win::resolve_command("wt");
            if wt.to_ascii_lowercase().ends_with("wt.exe") {
                (wt, vec!["-d".to_string(), p])
            } else {
                (
                    "cmd.exe".to_string(),
                    vec![
                        "/c".to_string(),
                        "start".to_string(),
                        String::new(),
                        "cmd.exe".to_string(),
                    ],
                )
            }
        }
    })
}

#[cfg(all(unix, not(target_os = "macos")))]
fn find_on_path(bin: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(bin))
        .find(|candidate| candidate.is_file())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn launch_command(
    target: Target,
    path: &Path,
    is_dir: bool,
) -> Result<(String, Vec<String>), String> {
    let p = path.to_string_lossy().into_owned();
    Ok(match target {
        // xdg-open has no "reveal" verb: a directory opens itself, a file
        // falls back to opening its parent folder (no selection).
        Target::FileManager => {
            if is_dir {
                ("xdg-open".to_string(), vec![p])
            } else {
                let parent = path
                    .parent()
                    .map(|d| d.to_string_lossy().into_owned())
                    .unwrap_or(p);
                ("xdg-open".to_string(), vec![parent])
            }
        }
        Target::Terminal => {
            // First known terminal emulator on PATH; unknown-by-flag ones
            // (x-terminal-emulator / xterm) simply inherit `current_dir`.
            if find_on_path("x-terminal-emulator").is_some() {
                ("x-terminal-emulator".to_string(), Vec::new())
            } else if find_on_path("gnome-terminal").is_some() {
                (
                    "gnome-terminal".to_string(),
                    vec![format!("--working-directory={p}")],
                )
            } else if find_on_path("konsole").is_some() {
                ("konsole".to_string(), vec!["--workdir".to_string(), p])
            } else if find_on_path("xterm").is_some() {
                ("xterm".to_string(), Vec::new())
            } else {
                return Err("no terminal emulator available".to_string());
            }
        }
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows", unix)))]
fn launch_command(
    _target: Target,
    _path: &Path,
    _is_dir: bool,
) -> Result<(String, Vec<String>), String> {
    Err("not supported on this platform".to_string())
}

fn launch(target: Target, path: &Path) -> Result<(), String> {
    let (program, args) = launch_command(target, path, path.is_dir())?;
    // `open -R <file>` should not leave the host's cwd behind: always start
    // from the target's own directory (the target itself when it is a folder).
    let cwd = if path.is_dir() {
        path
    } else {
        path.parent().unwrap_or(path)
    };
    spawn_detached(&program, &args, cwd)
}

// ── Action handlers ───────────────────────────────────────────────────────

/// `reveal_path` → show the path in the OS file manager: a directory opens
/// itself, a file is revealed (selected) in its parent folder.
/// Response: `{ ok: true, revealed: true }`.
pub fn handle_reveal(request: &Value) -> Value {
    let path = match resolve_request_path(request) {
        Ok(p) => p,
        Err(e) => return e,
    };
    match launch(Target::FileManager, &path) {
        Ok(()) => json!({ "ok": true, "revealed": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

/// `open_terminal` → open a terminal window at the folder.
/// Response: `{ ok: true, opened: true }`.
pub fn handle_terminal(request: &Value) -> Value {
    let path = match resolve_request_path(request) {
        Ok(p) => p,
        Err(e) => return e,
    };
    if !path.is_dir() {
        return json!({ "ok": false, "error": "not a directory" });
    }
    match launch(Target::Terminal, &path) {
        Ok(()) => json!({ "ok": true, "opened": true }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

// ── Tests ─────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_scope_id_is_rejected() {
        let err = resolve_request_path(&json!({})).unwrap_err();
        assert_eq!(err["error"], "missing scope_id");
    }

    #[test]
    fn unknown_scope_id_is_rejected() {
        let err = resolve_request_path(&json!({
            "scope_id": "no-such-scope",
            "relative_path": ""
        }))
        .unwrap_err();
        assert!(
            err["error"]
                .as_str()
                .unwrap_or("")
                .contains("unknown scope_id"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn non_string_relative_path_is_rejected_not_coerced_to_the_scope_root() {
        let err = resolve_request_path(&json!({
            "scope_id": "any-scope",
            "relative_path": 42
        }))
        .unwrap_err();
        assert!(
            err["error"]
                .as_str()
                .unwrap_or("")
                .contains("relative_path must be a string"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn launch_command_keeps_the_path_as_its_own_argument() {
        let path = Path::new("/tmp/some dir/with space");
        for target in [Target::FileManager, Target::Terminal] {
            let (program, args) = launch_command(target, path, true).expect("supported platform");
            assert!(!program.is_empty());
            // No shell: the path must appear as a single argv element, never
            // concatenated with other words or a shell invocation flag.
            assert!(
                args.iter().any(|a| a == "/tmp/some dir/with space"),
                "path missing from argv: {program} {args:?}"
            );
            assert!(!matches!(program.as_str(), "sh" | "bash" | "zsh" | "cmd"));
        }
    }

    #[test]
    fn leaf_name_has_comma_detects_commas_in_the_file_name_only() {
        assert!(leaf_name_has_comma(Path::new("/tmp/reports/report,v2.md")));
        assert!(leaf_name_has_comma(Path::new("report,v2.md")));
        // A comma in a directory component does not matter.
        assert!(!leaf_name_has_comma(Path::new(
            "/tmp/dir,with/comma/file.md"
        )));
        assert!(!leaf_name_has_comma(Path::new("/tmp/reports/report.md")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_argv_uses_open() {
        let path = Path::new("/Users/me/notes");
        let (program, args) = launch_command(Target::FileManager, path, true).unwrap();
        assert_eq!(program, "open");
        assert_eq!(args, vec!["/Users/me/notes"]);

        let (program, args) = launch_command(Target::Terminal, path, true).unwrap();
        assert_eq!(program, "open");
        assert_eq!(args, vec!["-a", "Terminal", "/Users/me/notes"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_reveal_selects_a_file_instead_of_opening_it() {
        let path = Path::new("/Users/me/notes/todo.md");
        let (program, args) = launch_command(Target::FileManager, path, false).unwrap();
        assert_eq!(program, "open");
        assert_eq!(args, vec!["-R", "/Users/me/notes/todo.md"]);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_file_manager_uses_explorer_with_the_folder_as_arg() {
        let path = Path::new("C:\\Users\\me\\notes");
        let (program, args) = launch_command(Target::FileManager, path, true).unwrap();
        assert_eq!(program, "explorer.exe");
        assert_eq!(args, vec!["C:\\Users\\me\\notes"]);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_reveal_selects_a_file() {
        let path = Path::new("C:\\Users\\me\\notes\\todo.md");
        let (program, args) = launch_command(Target::FileManager, path, false).unwrap();
        assert_eq!(program, "explorer.exe");
        assert_eq!(args, vec!["/select,C:\\Users\\me\\notes\\todo.md"]);
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn linux_file_manager_uses_xdg_open() {
        let path = Path::new("/home/me/notes");
        let (program, args) = launch_command(Target::FileManager, path, true).unwrap();
        assert_eq!(program, "xdg-open");
        assert_eq!(args, vec!["/home/me/notes"]);
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn linux_reveal_falls_back_to_the_parent_folder() {
        let path = Path::new("/home/me/notes/todo.md");
        let (program, args) = launch_command(Target::FileManager, path, false).unwrap();
        assert_eq!(program, "xdg-open");
        assert_eq!(args, vec!["/home/me/notes"]);
    }
}
