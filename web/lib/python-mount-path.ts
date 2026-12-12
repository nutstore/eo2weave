/**
 * Prefix under which the Python runtime (Pyodide) mounts the workspace.
 * `/mnt/{rootName}/...` in Python is `{rootName}/...` everywhere else.
 */
export const PYTHON_MOUNT_PREFIX = '/mnt'

/**
 * Strip the Python workspace mount prefix from a path.
 *
 * - `/mnt/foo/bar` -> `foo/bar` (no leading slash)
 * - `/mnt`         -> `` (workspace root)
 * - anything else  -> returned unchanged, including look-alikes such as
 *   `/mnt_assets/...` or `/mntfoo`
 *
 * The input is used as given: callers that accept Windows separators,
 * surrounding whitespace or `?query` suffixes normalize those first, and
 * callers that need a leading slash or a validated relative path apply that
 * after this call.
 */
export function stripPythonMountPrefix(path: string): string {
  if (path.startsWith(`${PYTHON_MOUNT_PREFIX}/`)) {
    return path.slice(PYTHON_MOUNT_PREFIX.length + 1)
  }
  if (path === PYTHON_MOUNT_PREFIX) return ''
  return path
}

/**
 * Turn a workspace path into the relative form used as a comparison or
 * lookup key: strip the Python mount prefix, otherwise drop one leading slash.
 *
 * - `/mnt/foo/bar` -> `foo/bar`
 * - `/mnt`         -> `` (workspace root)
 * - `/foo/bar`     -> `foo/bar`
 * - `foo/bar`      -> `foo/bar`
 *
 * Like `stripPythonMountPrefix`, separators are not normalized here.
 */
export function toWorkspaceRelativePath(path: string): string {
  const withoutMnt = stripPythonMountPrefix(path)
  if (withoutMnt !== path) return withoutMnt
  return path.startsWith('/') ? path.slice(1) : path
}
