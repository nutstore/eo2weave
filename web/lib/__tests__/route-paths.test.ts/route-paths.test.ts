import { describe, expect, it } from 'vitest'

import { chatPath, chatsPath, docsPath, projectsPath, projectWorkspacePath } from '../route-paths'

describe('lib/route-paths', () => {
  it('returns the project and chats home paths', () => {
    expect(projectsPath()).toBe('/projects')
    expect(chatsPath()).toBe('/chats')
  })

  it('builds the bare project workspace path without a workspace id', () => {
    expect(projectWorkspacePath('p1')).toBe('/projects/p1')
  })

  it('builds the canonical project workspace path with a workspace id', () => {
    expect(projectWorkspacePath('p1', 'w2')).toBe('/projects/p1/workspaces/w2')
  })

  it('percent-encodes project and workspace ids', () => {
    expect(projectWorkspacePath('p 1', 'w/2')).toBe('/projects/p%201/workspaces/w%2F2')
  })

  it('treats an empty workspace id as the bare form', () => {
    expect(projectWorkspacePath('p1', '')).toBe('/projects/p1')
  })

  it('builds the standalone chat path', () => {
    expect(chatPath('c1')).toBe('/chats/c1')
  })

  it('percent-encodes chat ids that need escaping', () => {
    expect(chatPath('a/b')).toBe('/chats/a%2Fb')
    expect(chatPath('a b')).toBe('/chats/a%20b')
    expect(chatPath('a?b')).toBe('/chats/a%3Fb')
  })

  it('builds docs paths from 0 to 4 segments', () => {
    expect(docsPath()).toBe('/docs')
    expect(docsPath('en')).toBe('/docs/en')
    expect(docsPath('en', 'guide')).toBe('/docs/en/guide')
    expect(docsPath('en', 'guide', 'intro')).toBe('/docs/en/guide/intro')
  })

  it('drops empty docs segments', () => {
    expect(docsPath('')).toBe('/docs')
    expect(docsPath('en', '', 'intro')).toBe('/docs/en/intro')
    expect(docsPath('', '', '')).toBe('/docs')
  })
})
