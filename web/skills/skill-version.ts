/**
 * Skill version comparison + update-vs-skip decision (issue #154).
 *
 * Pure module — no OPFS, no store imports — so the version semantics can be
 * unit-tested directly and reused by any install entry point.
 */

import { compareVersions, isKnownVersion } from '@/lib/version'

export { compareVersions, isKnownVersion }

/** What a re-install of a store skill should do with an existing install. */
export type SkillUpdateAction =
  /** Store is newer — overwrite the installed copy in place. */
  | 'update'
  /** Versions match — keep the installed copy ("Already installed"). */
  | 'current'
  /** Installed copy is newer than the store — skip, never downgrade. */
  | 'installed-newer'

/**
 * Whether a re-install of an ALREADY-INSTALLED skill with this update action
 * requires an explicit user confirmation before anything is written (#154,
 * round 2). Only `update` replaces installed content: a fresh install keeps
 * its existing opt-in, and `current` / `installed-newer` touch nothing.
 *
 * The agent's `install_skill` tool is policy-level `auto`, so the update
 * consent gate is enforced in code (not just prompt instructions) by checking
 * this decision before the install flow runs.
 */
export function skillUpdateNeedsConsent(action: SkillUpdateAction): boolean {
  return action === 'update'
}

/**
 * Decide the action for re-installing a skill the user already has.
 *
 * @param storeVersion     Version declared by the store ZIP's SKILL.md.
 * @param installedVersion Version declared by the installed SKILL.md.
 */
export function decideSkillUpdateAction(
  storeVersion: string,
  installedVersion: string
): SkillUpdateAction {
  // An unparseable version on either side is UNKNOWN, never "lower than
  // everything": lexical fallback would rank junk below a real version and
  // let a store release overwrite a locally modified install of unknown
  // provenance (#154 round 2). The conservative keep (never overwrite,
  // never downgrade) is the backstop for callers that reach us with junk.
  if (!isKnownVersion(storeVersion) || !isKnownVersion(installedVersion)) {
    return 'installed-newer'
  }
  const cmp = compareVersions(storeVersion, installedVersion)
  if (cmp > 0) return 'update'
  if (cmp < 0) return 'installed-newer'
  return 'current'
}

/**
 * Read a YAML scalar: strip surrounding quotes and drop an inline comment.
 * Returns '' when the value is empty or is not a plain scalar (a flow or
 * block collection has no scalar value).
 */
function readYamlScalar(raw: string): string {
  const s = raw.trim()
  if (!s) return ''
  const quote = s[0]
  if (quote === '"' || quote === "'") {
    // Quoted scalar: the value ends at the matching quote, everything after
    // it is an inline comment.
    const end = s.indexOf(quote, 1)
    if (end === -1) return '' // unterminated quote — not a scalar
    return s.slice(1, end).trim()
  }
  // Bare scalar: YAML only starts a comment at a "#" preceded by a space.
  const commentAt = s.search(/\s#/)
  const bare = commentAt === -1 ? s : s.slice(0, commentAt).trim()
  if (!bare) return ''
  // Flow/block collections are not scalars — the version stays unknown.
  if (/^[[{|>]/.test(bare)) return ''
  return bare
}

/**
 * Extract the `version:` frontmatter value from SKILL.md text. Returns
 * null when the text has no parseable version — callers treat null as
 * "unknown version" and keep the old (non-updating) behavior.
 *
 * The value is read as a YAML scalar: quotes are stripped, an inline comment
 * is dropped, and an empty value yields null (the next frontmatter field is
 * never consumed).
 */
export function parseSkillMdVersion(skillMdText: string): string | null {
  if (!skillMdText.startsWith('---')) return null
  const end = skillMdText.indexOf('---', 3)
  if (end === -1) return null
  const block = skillMdText.slice(3, end)
  for (const line of block.split('\n')) {
    // Top-level frontmatter key only — a nested `version:` is not the
    // skill's own version.
    const m = /^version\s*:(.*)$/.exec(line)
    if (!m) continue
    return readYamlScalar(m[1]!) || null
  }
  return null
}
