#!/usr/bin/env node
// Build all project components (shared UI package + browser extension + web frontend).
// Run from repo root: node scripts/build.mjs
import { $, cd } from 'zx'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(scriptDirectory, '..')

$.verbose = true

console.log('🔨 Building CreatorWeave...')
console.log('')

// Build shared UI package
console.log('🎨 Building shared UI package...')
cd(path.join(projectRoot, 'packages', 'ui'))
await $`pnpm run build`

// Build browser extension
console.log('📦 Building browser extension...')
cd(path.join(projectRoot, 'browser-extension'))
if (!fs.existsSync('node_modules')) {
  await $`pnpm install`
}
await $`pnpm run build`

// Build frontend
console.log('📦 Building frontend...')
cd(path.join(projectRoot, 'web'))
await $`pnpm run build`

console.log('')
console.log('✅ Build completed successfully!')
console.log(`📂 Next.js build: ${path.join(projectRoot, 'web', '.next')}/`)
console.log(`🔌 Extension: ${path.join(projectRoot, 'browser-extension', 'dist')}/`)
console.log(`🎨 UI package: ${path.join(projectRoot, 'packages', 'ui', 'dist')}/`)
console.log('')
console.log('To preview the build:')
console.log('  cd web && pnpm run preview')
