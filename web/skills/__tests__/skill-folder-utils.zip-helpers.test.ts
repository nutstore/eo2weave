/**
 * Regression tests for the skill zip-helper dedupe (issue #641):
 *
 * `findAllSkillMdPaths`, `buildFileTreeFromPaths` and the shared zip-entry
 * derivation core live in `skill-folder-utils.ts` and are consumed by both
 * the project-skill preview (`previewSkillZip`) and the user-skill import
 * pipeline (`user-skills-scanner`). These tests pin the shared behavior and
 * — via `previewUserSkillZip` — assert the scanner still maps the shared
 * core onto `ZipSkillEntry`'s `_commonRoot` shape (single + bundle), which
 * the import write path consumes.
 */

import { describe, expect, it } from 'vitest'
import { zipSync, strToU8 } from 'fflate'

import {
  buildFileTreeFromPaths,
  deriveSkillZipEntryCore,
  findAllSkillMdPaths,
} from '@/skills/skill-folder-utils'
import { previewUserSkillZip } from '@/skills/user-skills-scanner'

describe('findAllSkillMdPaths', () => {
  it('matches SKILL.md case-insensitively at any depth', () => {
    const paths = ['a/SKILL.md', 'b/c/skill.MD', 'skills/my-skill/Skill.md', 'SKILL.md.bak']
    expect(findAllSkillMdPaths(paths)).toEqual([
      'a/SKILL.md',
      'b/c/skill.MD',
      'skills/my-skill/Skill.md',
    ])
  })

  it('does not match similarly named files', () => {
    expect(findAllSkillMdPaths(['myskill.md', 'skill.md.txt', 'skill-doc.md', 'a/b.md'])).toEqual(
      []
    )
  })

  it('returns an empty array when no SKILL.md exists', () => {
    expect(findAllSkillMdPaths([])).toEqual([])
  })
})

describe('buildFileTreeFromPaths', () => {
  it('returns an empty tree for an empty path list', () => {
    expect(buildFileTreeFromPaths([])).toEqual([])
  })

  it('builds a sorted flat list for root-level files', () => {
    const tree = buildFileTreeFromPaths(['b.txt', 'a.txt'])
    expect(tree.map((e) => e.name)).toEqual(['a.txt', 'b.txt'])
    expect(tree.every((e) => e.kind === 'file')).toBe(true)
  })

  it('sorts directories before files, both alphabetically', () => {
    const tree = buildFileTreeFromPaths(['z.txt', 'm/2.txt', 'a/1.txt', 'b.txt'])
    expect(tree.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'directory:a',
      'directory:m',
      'file:b.txt',
      'file:z.txt',
    ])
  })

  it('merges duplicate directories and nests paths', () => {
    const tree = buildFileTreeFromPaths(['docs/a.md', 'docs/sub/b.md', 'docs/c.md'])
    const docs = tree[0]
    expect(docs.kind).toBe('directory')
    expect(docs.children!.map((e) => `${e.kind}:${e.name}`)).toEqual([
      'directory:sub',
      'file:a.md',
      'file:c.md',
    ])
    expect(docs.children![0].children).toEqual([{ name: 'b.md', kind: 'file' }])
  })
})

describe('deriveSkillZipEntryCore', () => {
  it('uses fallbackDirName for a root-level SKILL.md and collects every path', () => {
    const core = deriveSkillZipEntryCore(['SKILL.md', 'helper.ts'], 'SKILL.md', 'my-skill')
    expect(core).toMatchObject({ dirName: 'my-skill', fileCount: 2, commonRoot: '' })
    expect(core.entries.map((e) => `${e.kind}:${e.name}`).sort()).toEqual([
      'file:SKILL.md',
      'file:helper.ts',
    ])
  })

  it('derives dirName from the top-level folder and scopes files to it', () => {
    const core = deriveSkillZipEntryCore(
      ['my-skill/SKILL.md', 'my-skill/a.ts', 'other/README.md'],
      'my-skill/SKILL.md',
      'fallback'
    )
    expect(core).toMatchObject({ dirName: 'my-skill', fileCount: 2, commonRoot: 'my-skill/' })
    expect(core.entries.map((e) => e.name).sort()).toEqual(['SKILL.md', 'a.ts'])
  })

  it('takes the last segment for nested bundle layouts', () => {
    const core = deriveSkillZipEntryCore(
      ['skills/my-skill/SKILL.md', 'skills/my-skill/x.ts'],
      'skills/my-skill/SKILL.md',
      'fallback'
    )
    expect(core).toMatchObject({
      dirName: 'my-skill',
      commonRoot: 'skills/my-skill/',
      fileCount: 2,
    })
  })
})

describe('previewUserSkillZip keeps the ZipSkillEntry shape after the dedupe (#641)', () => {
  it('single-skill zip: dirName/fileCount preserved and _commonRoot set for the write path', async () => {
    const file = new File(
      [zipSync({ 'my-skill/SKILL.md': strToU8('# demo'), 'my-skill/a.ts': strToU8('x') })],
      'my-skill.zip'
    )
    const preview = await previewUserSkillZip(file)
    expect(preview.isBundle).toBe(false)
    expect(preview.skill).toMatchObject({
      dirName: 'my-skill',
      fileCount: 2,
      _commonRoot: 'my-skill/',
    })
  })

  it('bundle zip: per-skill _commonRoot points at each nested folder', async () => {
    const file = new File(
      [
        zipSync({
          'skills/alpha/SKILL.md': strToU8('# a'),
          'skills/alpha/a.txt': strToU8('a'),
          'skills/beta/SKILL.md': strToU8('# b'),
        }),
      ],
      'bundle.zip'
    )
    const preview = await previewUserSkillZip(file)
    expect(preview.isBundle).toBe(true)
    expect(preview.skills).toHaveLength(2)
    expect(preview.skills!.map((s) => `${s.dirName}@${s._commonRoot}`).sort()).toEqual([
      'alpha@skills/alpha/',
      'beta@skills/beta/',
    ])
  })
})
