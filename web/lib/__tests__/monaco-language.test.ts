import { describe, expect, it } from 'vitest'
import { getMonacoLanguage } from '../monaco-language'

describe('getMonacoLanguage', () => {
  it('maps common code file extensions', () => {
    expect(getMonacoLanguage('a.ts')).toBe('typescript')
    expect(getMonacoLanguage('a.tsx')).toBe('typescript')
    expect(getMonacoLanguage('a.js')).toBe('javascript')
    expect(getMonacoLanguage('a.jsx')).toBe('javascript')
    expect(getMonacoLanguage('a.json')).toBe('json')
    expect(getMonacoLanguage('a.md')).toBe('markdown')
    expect(getMonacoLanguage('a.py')).toBe('python')
    expect(getMonacoLanguage('a.go')).toBe('go')
    expect(getMonacoLanguage('a.rs')).toBe('rust')
    expect(getMonacoLanguage('a.java')).toBe('java')
    expect(getMonacoLanguage('a.sql')).toBe('sql')
  })

  it('maps style and markup extensions', () => {
    expect(getMonacoLanguage('a.html')).toBe('html')
    expect(getMonacoLanguage('a.css')).toBe('css')
    expect(getMonacoLanguage('a.scss')).toBe('scss')
    expect(getMonacoLanguage('a.xml')).toBe('xml')
    expect(getMonacoLanguage('a.vue')).toBe('html')
  })

  it('maps yaml / shell variants and dockerfile', () => {
    expect(getMonacoLanguage('a.yml')).toBe('yaml')
    expect(getMonacoLanguage('a.yaml')).toBe('yaml')
    expect(getMonacoLanguage('a.sh')).toBe('shell')
    expect(getMonacoLanguage('a.bash')).toBe('shell')
    expect(getMonacoLanguage('a.zsh')).toBe('shell')
    expect(getMonacoLanguage('.dockerfile')).toBe('dockerfile')
    expect(getMonacoLanguage('deploy.dockerfile')).toBe('dockerfile')
  })

  it('recognizes conventional bare Dockerfile basenames', () => {
    expect(getMonacoLanguage('Dockerfile')).toBe('dockerfile')
    expect(getMonacoLanguage('docker/Dockerfile')).toBe('dockerfile')
    expect(getMonacoLanguage('Dockerfile.prod')).toBe('dockerfile')
    expect(getMonacoLanguage('docker/Dockerfile.dev')).toBe('dockerfile')
    expect(getMonacoLanguage('mydockerfile')).toBe('plaintext')
  })

  it('recognizes conventional Dockerfile basenames in Windows-style paths', () => {
    expect(getMonacoLanguage('C:\\repo\\Dockerfile')).toBe('dockerfile')
    expect(getMonacoLanguage('C:\\repo\\Dockerfile.prod')).toBe('dockerfile')
    expect(getMonacoLanguage('deploy\\prod.dockerfile')).toBe('dockerfile')
  })

  it('lets real extensions win over the Dockerfile basename rule', () => {
    expect(getMonacoLanguage('Dockerfile.ts')).toBe('typescript')
    expect(getMonacoLanguage('Dockerfile.py')).toBe('python')
    expect(getMonacoLanguage('docker/Dockerfile.dev')).toBe('dockerfile')
  })

  it('maps C-family and other language extensions', () => {
    expect(getMonacoLanguage('a.c')).toBe('c')
    expect(getMonacoLanguage('a.h')).toBe('c')
    expect(getMonacoLanguage('a.cpp')).toBe('cpp')
    expect(getMonacoLanguage('a.hpp')).toBe('cpp')
    expect(getMonacoLanguage('a.php')).toBe('php')
    expect(getMonacoLanguage('a.rb')).toBe('ruby')
    expect(getMonacoLanguage('a.swift')).toBe('swift')
    expect(getMonacoLanguage('a.kt')).toBe('kotlin')
  })

  it('forces csv to plaintext and falls back for unknown extensions', () => {
    expect(getMonacoLanguage('data.csv')).toBe('plaintext')
    expect(getMonacoLanguage('archive.zst')).toBe('plaintext')
    expect(getMonacoLanguage('Makefile')).toBe('plaintext')
  })

  it('is case-insensitive on the extension', () => {
    expect(getMonacoLanguage('README.MD')).toBe('markdown')
    expect(getMonacoLanguage('Script.PY')).toBe('python')
    expect(getMonacoLanguage('Main.CPP')).toBe('cpp')
  })
})
