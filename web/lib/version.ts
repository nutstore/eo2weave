/**
 * SemVer-ish version comparison shared across the web app.
 *
 * Pure module — no store or UI imports — so skill updates, extension
 * outdated-banner checks, and browser-version gating all share one
 * set of precedence rules.
 */

/** A version split into the parts SemVer precedence compares. */
interface ParsedVersion {
  /** Numeric core segments (major, minor, patch — missing ones count as 0). */
  core: number[]
  /** Dot-separated prerelease identifiers (empty for a stable release). */
  prerelease: string[]
}

/**
 * Parse a semver-ish version string ("1.2.3", "1.2.3-beta.1", "2.0").
 *
 * Build metadata (`+build`) is dropped — SemVer says it must not affect
 * precedence. Returns null when the string carries no numeric core, i.e. it
 * is not a version at all.
 */
function parseVersion(raw: string): ParsedVersion | null {
  const s = raw.trim().replace(/^v/i, '')
  const m = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s)
  if (!m) return null
  return {
    core: m[1]!.split('.').map((n) => Number(n)),
    prerelease: m[2] ? m[2]!.split('.') : [],
  }
}

/** Compare the numeric core segments (missing segments count as 0). */
function compareCore(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const na = a[i] ?? 0
    const nb = b[i] ?? 0
    if (na !== nb) return na < nb ? -1 : 1
  }
  return 0
}

/**
 * Compare prerelease identifiers per SemVer: numeric identifiers compare
 * numerically and rank below alphanumeric ones, alphanumeric identifiers
 * compare lexically, and a longer prerelease outranks a shorter one when all
 * shared identifiers are equal.
 */
function comparePrerelease(a: string[], b: string[]): number {
  // A release outranks any prerelease of the same core version.
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1

  const shared = Math.min(a.length, b.length)
  for (let i = 0; i < shared; i++) {
    const x = a[i]!
    const y = b[i]!
    const xNum = /^\d+$/.test(x)
    const yNum = /^\d+$/.test(y)
    if (xNum && yNum) {
      const nx = Number(x)
      const ny = Number(y)
      if (nx !== ny) return nx < ny ? -1 : 1
      continue
    }
    // Numeric identifiers always have lower precedence than alphanumeric ones.
    if (xNum !== yNum) return xNum ? -1 : 1
    if (x !== y) return x < y ? -1 : 1
  }
  if (a.length === b.length) return 0
  return a.length < b.length ? -1 : 1
}

/**
 * Compare two semver-ish version strings ("1.2.3"). Returns -1 if a < b,
 * 0 if equal, 1 if a > b.
 *
 * SemVer precedence: missing numeric segments count as 0, a prerelease ranks
 * BELOW the matching stable release, prerelease identifiers compare
 * numerically/lexically per SemVer, and build metadata is ignored. A version
 * that is not a version at all ranks below any parseable one — an unknown
 * version can never justify overwriting a real install.
 */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa && !pb) {
    // Neither side is a version — order them deterministically so the
    // decision stays stable instead of flipping between runs.
    const sa = a.trim()
    const sb = b.trim()
    if (sa === sb) return 0
    return sa < sb ? -1 : 1
  }
  if (!pa) return -1
  if (!pb) return 1

  const core = compareCore(pa.core, pb.core)
  if (core !== 0) return core
  return comparePrerelease(pa.prerelease, pb.prerelease)
}

/** True when the string is a parseable semver-ish version, not junk text. */
export function isKnownVersion(raw: string): boolean {
  return parseVersion(raw) !== null
}
