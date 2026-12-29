import { describe, expect, it } from 'vitest'
import { compareVersions } from '../version'

describe('compareVersions', () => {
  it('orders numeric segments numerically', () => {
    expect(compareVersions('1.1.2', '1.1.3')).toBe(-1)
    expect(compareVersions('1.1.3', '1.1.2')).toBe(1)
    expect(compareVersions('1.1.3', '1.1.3')).toBe(0)
    expect(compareVersions('1.2', '1.1.9')).toBe(1)
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1)
  })

  it('treats missing segments as zero', () => {
    expect(compareVersions('1.1', '1.1.0')).toBe(0)
    expect(compareVersions('1', '1.0.0')).toBe(0)
  })

  it('ranks a prerelease BELOW the matching stable release (SemVer)', () => {
    expect(compareVersions('1.2.0-beta', '1.2.0')).toBe(-1)
    expect(compareVersions('1.2.0', '1.2.0-beta')).toBe(1)
    expect(compareVersions('1.2.0-beta', '1.2.0-alpha')).toBe(1)
    expect(compareVersions('1.2.0-alpha.1', '1.2.0-alpha')).toBe(1)
    expect(compareVersions('1.2.0-alpha.1', '1.2.0-alpha.2')).toBe(-1)
  })

  it('compares prerelease identifiers numerically and lexically per SemVer', () => {
    // Numeric identifiers compare numerically (not lexically).
    expect(compareVersions('1.2.0-beta.2', '1.2.0-beta.10')).toBe(-1)
    // A numeric identifier ranks below an alphanumeric one.
    expect(compareVersions('1.2.0-1', '1.2.0-alpha')).toBe(-1)
    // Alphanumeric identifiers compare lexically (ASCII order).
    expect(compareVersions('1.2.0-alpha', '1.2.0-beta')).toBe(-1)
    expect(compareVersions('1.2.0-rc.1', '1.2.0-rc.2')).toBe(-1)
  })

  it('ignores build metadata for precedence', () => {
    expect(compareVersions('1.2.0+build.1', '1.2.0+build.2')).toBe(0)
    expect(compareVersions('1.2.0+build.1', '1.2.0')).toBe(0)
    expect(compareVersions('1.2.0-alpha+build.1', '1.2.0-alpha')).toBe(0)
  })

  it('compares a prerelease against a different core by core first', () => {
    expect(compareVersions('1.2.0-beta', '1.1.9')).toBe(1)
    expect(compareVersions('1.2.0', '1.10.0-beta')).toBe(-1)
  })
})
