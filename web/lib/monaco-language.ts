/**
 * Filename -> Monaco language ID mapping shared by all Monaco-based viewers
 * (FilePreview, SkillFileEditor). Extracted from FilePreview.tsx so every
 * editor highlights the same file the same way.
 */
export function getMonacoLanguage(path: string): string {
  const lower = path.toLowerCase().replace(/\\/g, '/')
  const basename = lower.split('/').pop() ?? lower
  if (lower.endsWith('.dockerfile')) return 'dockerfile'
  if (lower.endsWith('.ts')) return 'typescript'
  if (lower.endsWith('.tsx')) return 'typescript'
  if (lower.endsWith('.js')) return 'javascript'
  if (lower.endsWith('.jsx')) return 'javascript'
  if (lower.endsWith('.json')) return 'json'
  if (lower.endsWith('.html')) return 'html'
  if (lower.endsWith('.css')) return 'css'
  if (lower.endsWith('.scss')) return 'scss'
  if (lower.endsWith('.md')) return 'markdown'
  if (lower.endsWith('.py')) return 'python'
  if (lower.endsWith('.go')) return 'go'
  if (lower.endsWith('.rs')) return 'rust'
  if (lower.endsWith('.java')) return 'java'
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml'
  if (lower.endsWith('.csv')) return 'plaintext'
  if (lower.endsWith('.xml')) return 'xml'
  if (lower.endsWith('.sql')) return 'sql'
  if (lower.endsWith('.sh')) return 'shell'
  if (lower.endsWith('.bash')) return 'shell'
  if (lower.endsWith('.zsh')) return 'shell'
  if (lower.endsWith('.dockerfile')) return 'dockerfile'
  if (lower.endsWith('.vue')) return 'html'
  if (lower.endsWith('.php')) return 'php'
  if (lower.endsWith('.rb')) return 'ruby'
  if (lower.endsWith('.swift')) return 'swift'
  if (lower.endsWith('.kt')) return 'kotlin'
  if (lower.endsWith('.c')) return 'c'
  if (lower.endsWith('.cpp') || lower.endsWith('.hpp')) return 'cpp'
  if (lower.endsWith('.h')) return 'c'
  // Conventional bare Dockerfile basenames, checked after real extensions so a
  // file like Dockerfile.ts keeps its TypeScript highlighting.
  if (basename === 'dockerfile' || basename.startsWith('dockerfile.')) return 'dockerfile'
  return 'plaintext'
}
