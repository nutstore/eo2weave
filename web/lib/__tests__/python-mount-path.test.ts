import { describe, expect, it } from 'vitest'

import { stripPythonMountPrefix, toWorkspaceRelativePath } from '../python-mount-path'

describe('lib/python-mount-path', () => {
  it('strips the /mnt/ prefix without leaving a leading slash', () => {
    expect(stripPythonMountPrefix('/mnt/project/src/a.ts')).toBe('project/src/a.ts')
    expect(stripPythonMountPrefix('/mnt/project')).toBe('project')
  })

  it('maps the bare mount point to the workspace root', () => {
    expect(stripPythonMountPrefix('/mnt')).toBe('')
    expect(stripPythonMountPrefix('/mnt/')).toBe('')
  })

  it('only strips the first mount segment', () => {
    expect(stripPythonMountPrefix('/mnt//project')).toBe('/project')
    expect(stripPythonMountPrefix('/mnt/mnt/x')).toBe('mnt/x')
  })

  it('leaves look-alike and non-mount paths unchanged', () => {
    expect(stripPythonMountPrefix('/mnt_assets/logo.png')).toBe('/mnt_assets/logo.png')
    expect(stripPythonMountPrefix('/mntfoo/a')).toBe('/mntfoo/a')
    expect(stripPythonMountPrefix('project/mnt/a')).toBe('project/mnt/a')
    expect(stripPythonMountPrefix('/project/a')).toBe('/project/a')
    expect(stripPythonMountPrefix('')).toBe('')
  })

  describe('toWorkspaceRelativePath', () => {
    it('strips the mount prefix', () => {
      expect(toWorkspaceRelativePath('/mnt/project/a.ts')).toBe('project/a.ts')
      expect(toWorkspaceRelativePath('/mnt')).toBe('')
    })

    it('drops a single leading slash from other absolute paths', () => {
      expect(toWorkspaceRelativePath('/project/a.ts')).toBe('project/a.ts')
      expect(toWorkspaceRelativePath('/mnt_assets/a.png')).toBe('mnt_assets/a.png')
      expect(toWorkspaceRelativePath('//project')).toBe('/project')
      expect(toWorkspaceRelativePath('/')).toBe('')
    })

    it('leaves relative paths unchanged', () => {
      expect(toWorkspaceRelativePath('project/a.ts')).toBe('project/a.ts')
      expect(toWorkspaceRelativePath('')).toBe('')
    })
  })
})
