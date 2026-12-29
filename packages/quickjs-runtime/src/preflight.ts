import { parse } from '@babel/parser'
import type { ExecuteRequest, ExecutionMode, ExecutionResult } from './types'

export interface Diagnostic {
  line: number
  column: number
  message: string
  frame: string
}

function wrapCode(code: string): string {
  return `(async function () {\n"use strict";\n${code}\n})()`
}

const serialize = '.then(value => __qjsJson(value === undefined ? null : value))'

function moduleSource(source: string, meta: ExecuteRequest['importMeta']) {
  if (!meta) return source
  // Use direct assignments so initialization cannot shadow guest bindings.
  const setup = Object.entries(meta)
    .map(([key, value]) => `import.meta[${JSON.stringify(key)}] = ${JSON.stringify(value)};`)
    .join(' ')
  return `${setup}\n${source.replace(/^#![^\n]*/, '')}`
}

/** Parse before evaluating or loading dependencies. Never infer imports from text. */
export function prepareSource(
  code: string,
  mode: ExecutionMode = 'body',
  importMeta?: ExecuteRequest['importMeta']
) {
  if (code.length > 1024 * 1024)
    return {
      diagnostic: { line: 1, column: 1, message: 'Source exceeds 1 Mi character limit', frame: '' },
    }
  const lineOffset = mode === 'module' ? 0 : 2
  try {
    const imports = new Set<string>()
    const input = mode === 'module' ? code : wrapCode(code)
    const { program } = parse(input, {
      sourceType: mode === 'body' ? 'script' : 'module',
      // Only the synthetic wrapper can contain static imports. Check their
      // placement below before allowing the host to load any dependencies.
      allowImportExportEverywhere: mode === 'module-body',
      createImportExpressions: true,
    })
    if (mode === 'body') {
      inspectImports(program)
      return { source: input + serialize, imports }
    }
    if (mode === 'module') {
      inspectImports(program, imports)
      return { source: moduleSource(input, importMeta), imports }
    }

    // Every module-body is an ESM default export, including a plain return.
    // Parse the async function itself so declarations have function scope.
    const statement = program.body[0]
    if (
      program.body.length !== 1 ||
      statement?.type !== 'ExpressionStatement' ||
      statement.expression.type !== 'CallExpression' ||
      statement.expression.callee.type !== 'FunctionExpression'
    )
      throw new SyntaxError('Expected an async function body')
    const block = statement.expression.callee.body
    inspectImports(block, imports, new Set(block.body))
    const declarations: string[] = []
    let body = ''
    let offset = 0
    for (const node of block.body) {
      if (node.type !== 'ImportDeclaration') continue
      declarations.push(input.slice(node.start!, node.end!))
      body += input.slice(offset, node.start!) + ';'
      offset = node.end!
    }
    body += input.slice(offset)
    const source = `${declarations.join('\n')}\nexport default await ${body}${serialize}`
    return { source: moduleSource(source, importMeta), imports }
  } catch (error) {
    const caught = error as Error & { loc?: { line: number; column: number } }
    const lines = code.split('\n')
    const line = Math.max(1, Math.min(lines.length, (caught.loc?.line ?? 1) - lineOffset))
    const column = (caught.loc?.column ?? 0) + 1
    return {
      diagnostic: {
        line,
        column,
        message: caught.message.replace(/ \(\d+:\d+\)$/, ''),
        frame: `${line} | ${lines[line - 1]}\n${' '.repeat(String(line).length + 3 + column - 1)}^`,
      },
    }
  }
}

export function preflight(code: string, mode?: ExecutionMode): Diagnostic[] {
  const { diagnostic } = prepareSource(code, mode)
  return diagnostic ? [diagnostic] : []
}

export function diagnosticMessage(d: Diagnostic): string {
  return `${d.message} at ${d.line}:${d.column}\n${d.frame}`
}

export function preflightFailure(code: string, mode?: ExecutionMode): ExecutionResult | null {
  const { diagnostic } = prepareSource(code, mode)
  return diagnostic
    ? { ok: false, error: { code: 'JS_PREFLIGHT_FAILED', message: diagnosticMessage(diagnostic) } }
    : null
}

/** Collect literal dependencies for asynchronous preloading, or forbid module access. */
function inspectImports(
  node: unknown,
  imports?: Set<string>,
  topLevel?: ReadonlySet<unknown>
): void {
  if (!node || typeof node !== 'object') return
  const value = node as Record<string, unknown> & {
    type?: string
    loc?: { start: unknown }
    meta?: { name?: string }
    source?: { type: string; value: string }
  }
  if (topLevel && value.type === 'ImportDeclaration' && !topLevel.has(node))
    throw Object.assign(new SyntaxError('Static imports must be at the top level'), {
      loc: value.loc?.start,
    })
  if (topLevel && value.type?.startsWith('Export'))
    throw Object.assign(new SyntaxError('Use return instead of export in a function body'), {
      loc: value.loc?.start,
    })
  if (
    !imports &&
    (value.type === 'ImportExpression' ||
      (value.type === 'MetaProperty' && value.meta?.name === 'import'))
  )
    throw Object.assign(new Error('Module imports and import.meta are unavailable'), {
      loc: value.loc?.start,
    })
  if (value.source?.type === 'StringLiteral') imports?.add(value.source.value)
  for (const [key, child] of Object.entries(value)) {
    if (key === 'loc') continue
    if (Array.isArray(child)) child.forEach((item) => inspectImports(item, imports, topLevel))
    else inspectImports(child, imports, topLevel)
  }
}
