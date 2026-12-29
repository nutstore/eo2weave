/** Relative names are resolved against the importer, never the host filesystem. */
export function resolveModuleName(base: string, specifier: string): string {
  if (!specifier.startsWith('./') && !specifier.startsWith('../')) return specifier
  const parts = base.split('/')
  parts.pop()
  for (const part of specifier.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (parts.length > 1 || parts[0]) parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

export function createModuleLoader(modules: Record<string, string> = {}) {
  return {
    normalize: resolveModuleName,
    load(name: string): string {
      if (!Object.hasOwn(modules, name)) throw new Error(`Module unavailable: ${name}`)
      return modules[name]!
    },
  }
}
