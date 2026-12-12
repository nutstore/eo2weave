import { describe, expect, it } from 'vitest'

import { stripPythonMountPrefix } from '../python-mount-path'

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
})
