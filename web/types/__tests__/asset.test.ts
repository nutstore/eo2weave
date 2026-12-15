import { describe, it, expect } from 'vitest'
import { inferMimeType } from '../asset'

describe('inferMimeType', () => {
  it('maps common extensions to their MIME types', () => {
    expect(inferMimeType('report.pdf')).toBe('application/pdf')
    expect(inferMimeType('photo.PNG')).toBe('image/png')
    expect(inferMimeType('data.json')).toBe('application/json')
    expect(inferMimeType('notes.md')).toBe('text/markdown')
    expect(inferMimeType('config.yaml')).toBe('application/x-yaml')
  })

  it('uses only the last extension, case-insensitively', () => {
    expect(inferMimeType('a/b/c.JS')).toBe('text/javascript')
    expect(inferMimeType('archive.tar.gz')).toBe('application/gzip')
  })

  it('handles extension-less names', () => {
    expect(inferMimeType('Makefile')).toBe('application/octet-stream')
    expect(inferMimeType('Makefile', 'text/plain')).toBe('text/plain')
  })

  it('falls back to application/octet-stream by default', () => {
    expect(inferMimeType('file.unknownext')).toBe('application/octet-stream')
  })

  it('honors the explicit fallback for text-oriented backends', () => {
    expect(inferMimeType('file.unknownext', 'text/plain')).toBe('text/plain')
  })

  it('covers extensions the agent-facing backends previously carried locally', () => {
    // From workspace-backend: code extensions
    expect(inferMimeType('app.tsx')).toBe('text/typescript')
    expect(inferMimeType('app.jsx')).toBe('text/javascript')
    expect(inferMimeType('mod.mjs')).toBe('text/javascript')
    expect(inferMimeType('main.py')).toBe('text/x-python')
    expect(inferMimeType('lib.rs')).toBe('text/rust')
    expect(inferMimeType('main.go')).toBe('text/go')
    expect(inferMimeType('Cargo.toml')).toBe('text/toml')
    expect(inferMimeType('core.wasm')).toBe('application/wasm')
    expect(inferMimeType('note.nol')).toBe('application/zip')
    // From assets-backend
    expect(inferMimeType('data.tsv')).toBe('text/tab-separated-values')
    // From team-backend
    expect(inferMimeType('events.jsonl')).toBe('application/x-ndjson')
    // From read-image/ocr tools
    expect(inferMimeType('scan.bmp')).toBe('image/bmp')
  })
})
