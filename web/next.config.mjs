import path from 'node:path'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const dirname = path.dirname(fileURLToPath(import.meta.url))
const buildId = process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || process.env.npm_package_version || 'dev'

// ─── Browser extension "latest version" ────────────────────────────────────
// The web build ships the browser extension (prepare-static-assets.mjs builds
// browser-extension and copies dist/chrome-mv3 into public/extension), so the
// extension's package.json version IS the latest installable version. Read it
// directly instead of requiring EXTENSION_LATEST_VERSION to be set manually in
// every build environment (it never was, so the settings page showed "0.0.0"
// and the outdated-extension banner could never trigger). The env var still
// wins when explicitly set (e.g. to pin a different version during rollout).
const extensionLatestVersion =
  process.env.EXTENSION_LATEST_VERSION ||
  JSON.parse(
    readFileSync(path.resolve(dirname, '..', 'browser-extension', 'package.json'), 'utf8'),
  ).version ||
  '0.0.0'

// ─── Deployment region (build-time required) ─────────────────────────────
// The domestic (weave.eo2suite.cn) and international (weave.eo2suite.com)
// sites are BUILT separately; NEXT_PUBLIC_DEPLOY_REGION is inlined into each
// build at compile time. Production builds MUST set it explicitly so a
// misconfigured CI job fails fast instead of silently shipping the default
// region's language to the wrong domain.
//   NEXT_PUBLIC_DEPLOY_REGION=cn      → domestic build (Chinese privacy policy)
//   NEXT_PUBLIC_DEPLOY_REGION=global  → international build (English privacy policy)
const DEPLOY_REGION_VALUES = ['cn', 'global']
if (
  process.env.NODE_ENV === 'production' &&
  !DEPLOY_REGION_VALUES.includes(process.env.NEXT_PUBLIC_DEPLOY_REGION)
) {
  throw new Error(
    [
      '[next.config] NEXT_PUBLIC_DEPLOY_REGION is required for production builds.',
      `Expected one of: ${DEPLOY_REGION_VALUES.map((v) => `'${v}'`).join(' | ')} (got ${JSON.stringify(process.env.NEXT_PUBLIC_DEPLOY_REGION)}).`,
      "Set it in the build environment: cn for the domestic deployment (weave.eo2suite.cn), global for the international one (weave.eo2suite.com).",
      'Local dev is exempt and defaults to global (English).',
    ].join('\n')
  )
}

// ─── Gateway credentials must arrive as a PAIR (production) ───────────────
// The gateway base URL and client id name the SAME deployment's gateway.
// A production CN build with exactly one of them is a misconfigured
// pipeline — e.g. a preview build (ai-demo.jianguoyun.com) leaking its
// client id into the production job — and would silently ship a build
// whose recharge entry points at one host while auth talks to the other.
// Fail fast like the region check above. Both unset is fine: the gateway
// falls back to its defaults and stays hidden (ENABLE_LLM_GATEWAY off).
const gatewayBaseUrl = (process.env.NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL || '').trim()
const gatewayClientId = (process.env.NEXT_PUBLIC_JIANGUOYUN_AI_CLIENT_ID || '').trim()
if (
  process.env.NODE_ENV === 'production' &&
  (!gatewayBaseUrl) !== (!gatewayClientId)
) {
  throw new Error(
    [
      '[next.config] The Nutstore AI gateway credentials are half-configured.',
      `NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL = ${gatewayBaseUrl ? 'set' : 'UNSET'}, NEXT_PUBLIC_JIANGUOYUN_AI_CLIENT_ID = ${gatewayClientId ? 'set' : 'UNSET'}.`,
      'They must be provided together (same deployment) or left unset together.',
      'A preview deployment should set both to its own values, e.g. BASE_URL=https://ai-demo.jianguoyun.com + its own client id.',
    ].join('\n')
  )
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Project and workspace IDs live in browser OPFS/SQLite and are resolved by
  // runtime App Router routes. Do not use `output: 'export'`: arbitrary local
  // IDs cannot be enumerated at build time.
  outputFileTracingRoot: path.resolve(dirname, '..'),
  // Produce a self-contained Node server for the overseas AKS image. This
  // preserves the normal `.next` output used by the domestic EdgeOne build,
  // while adding `.next/standalone` for Docker/Kubernetes packaging.
  output: 'standalone',
  // Keep effect execution consistent with production while debugging startup.
  reactStrictMode: false,
  // Linting remains an explicit repository check. The existing application has
  // a broader legacy ESLint baseline, so it must not prevent runtime builds.
  eslint: {
    ignoreDuringBuilds: true,
  },
  // Required for @sqlite.org/sqlite-wasm OPFS VFS (crossOriginIsolated → SharedArrayBuffer/Atomics).
  // Provider configurations may repeat these headers, but runtime responses
  // must also be correct on a provider-neutral Next host.
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
      {
        // WordPress embeds third-party images that do not opt in to COEP.
        source: '/blog/:path*',
        headers: [
          { key: 'Cross-Origin-Embedder-Policy', value: 'unsafe-none' },
        ],
      },
    ]
  },
  transpilePackages: [
    '@creatorweave/config',
    '@creatorweave/i18n',
    '@creatorweave/js-stdlib',
    '@creatorweave/quickjs-runtime',
    '@creatorweave/shared',
    '@creatorweave/fs-provider',
    '@creatorweave/skills-system',
    '@creatorweave/ui',
  ],
  env: {
    NEXT_PUBLIC_APP_BUILD_ID: buildId,
    NEXT_PUBLIC_APP_VERSION: process.env.npm_package_version || '0.0.0',
    NEXT_PUBLIC_EXTENSION_LATEST_VERSION: extensionLatestVersion,
    NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL:
      process.env.NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL || '',
    NEXT_PUBLIC_JIANGUOYUN_AI_CLIENT_ID:
      process.env.NEXT_PUBLIC_JIANGUOYUN_AI_CLIENT_ID || '',
    // DataFinder analytics — the ONLY switch is a non-empty app_id; empty
    // keeps analytics fully dark (see lib/analytics/config.ts).
    // NEXT_PUBLIC_* is INLINED AT BUILD TIME: editing .env requires a rebuild,
    // restarting the process is not enough.
    NEXT_PUBLIC_DATAFINDER_APP_ID: process.env.NEXT_PUBLIC_DATAFINDER_APP_ID || '',
    NEXT_PUBLIC_DATAFINDER_CHANNEL: process.env.NEXT_PUBLIC_DATAFINDER_CHANNEL || '',
    NEXT_PUBLIC_DATAFINDER_SCRIPT_SRC: process.env.NEXT_PUBLIC_DATAFINDER_SCRIPT_SRC || '',
  },
  webpack(config, { webpack, isServer, dev }) {
    // Next's eval-source-map keeps module sources and base64 maps in executable
    // strings (794 MB measured in a dev tab). External maps keep source debugging
    // available without embedding those copies in every downloaded script.
    // Next 15 installs its own EvalSourceMapDevToolPlugin and restores devtool
    // after this callback. Remove that plugin and select the replacement when
    // webpack creates the compiler, before it installs its devtool plugin.
    //   CW_WEBPACK_DEVTOOL=false pnpm dev            disables maps entirely
    //   CW_WEBPACK_DEVTOOL=eval-source-map pnpm dev  restores Next's faster rebuilds
    if (dev && !isServer) {
      const requestedDevtool = process.env.CW_WEBPACK_DEVTOOL || 'source-map'
      const devtool = requestedDevtool === 'false' ? false : requestedDevtool
      config.plugins = config.plugins.filter(
        (plugin) => plugin?.constructor?.name !== 'EvalSourceMapDevToolPlugin'
      )
      config.plugins.push({
        apply(compiler) {
          compiler.options.devtool = devtool
        },
      })
    }
    // This client-heavy application produces a multi-gigabyte persistent
    // webpack cache; disable it so builds remain viable in
    // constrained CI and local disk environments.
    config.cache = false
    config.module.rules.push({
      resourceQuery: /raw/,
      type: 'asset/source',
    })

    if (isServer) {
      // monaco-editor reads `window` at module scope, so evaluating it in the
      // SSR/prerender bundle throws "window is not defined". The app is fully
      // client-rendered, so the server build never needs the real package.
      // Rewrite EVERY monaco request — bare specifier AND deep ESM worker
      // paths (monaco-editor/esm/vs/...) — to an empty stub. The replacement
      // plugin is required because object-form resolve.alias cannot remap
      // sub-path requests to a single file.
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /^monaco-editor(?:\/|$)/,
          path.join(dirname, 'shims/monaco-editor.server.ts')
        )
      )
      // @sqlite.org/sqlite-wasm's `node` export condition resolves to
      // dist/node.mjs, which requires node:fs/os/path at module scope. The
      // server bundle never runs SQLite (browser worker + OPFS only) and the
      // bundled require cannot resolve those builtins, so prerendering logged
      // `Cannot find module 'node:fs'` for every static page. Alias it to a
      // stub instead. This is an alias rather than a NormalModuleReplacement
      // plugin so it also reaches the worker child compilation that
      // `new Worker(new URL('./sqlite-worker.ts', import.meta.url))` creates.
      config.resolve.alias = {
        ...(config.resolve.alias || {}),
        '@sqlite.org/sqlite-wasm$': path.join(dirname, 'shims/sqlite-wasm.server.ts'),
      }
      // @earendil-works/pi-ai's env-api-keys module eagerly runs
      // `import("node:" + "fs" | "os" | "path")` whenever process.versions.node
      // exists. The specifier is a runtime expression, so webpack cannot
      // resolve it: the imports reject with MODULE_NOT_FOUND and, with no
      // `.catch` in the library, every prerendered page logged three unhandled
      // rejections. Provider API-key lookup only matters in the browser, so the
      // server build gets a stub with the same exports.
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /[\\/]env-api-keys\.js$/,
          (resource) => {
            if (resource.context?.includes('@earendil-works/pi-ai')) {
              resource.request = path.join(dirname, 'shims/pi-ai-env-api-keys.server.ts')
            }
          }
        )
      )
      // fall through: server bundles still need the node:zlib replacement and
      // fs/path/process fallbacks below — do NOT return early here.
    }

    // `just-bash` intentionally leaves node:zlib external in its browser
    // bundle. Webpack treats the node: prefix as a URI scheme before normal
    // aliases are applied, so replace the request at the module-factory stage.
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(
        /^node:zlib$/,
        path.join(dirname, 'shims/node-zlib.ts'),
      ),
    )

    // Workspace packages use `@/…` for their own `src` roots, while the web
    // app uses it for web/. Resolve both forms explicitly from the issuer.
    const packagesDir = path.resolve(dirname, '../packages')
    config.plugins.push(
      new webpack.NormalModuleReplacementPlugin(/^@\//, (resource) => {
        const relativeContext = path.relative(packagesDir, resource.context)
        if (!relativeContext.startsWith('..') && !path.isAbsolute(relativeContext)) {
          const [packageName] = relativeContext.split(path.sep)
          if (packageName) {
            resource.request = path.join(packagesDir, packageName, 'src', resource.request.slice(2))
            return
          }
        }

        resource.request = path.join(dirname, resource.request.slice(2))
      })
    )

    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      'node:zlib': path.join(dirname, 'shims/node-zlib.ts'),
      zlib: path.join(dirname, 'shims/node-zlib.ts'),
      '@mongodb-js/zstd': false,
    }
    config.resolve.fallback = {
      ...(config.resolve.fallback || {}),
      fs: false,
      path: false,
      process: false,
    }
    return config
  },
}

export default nextConfig
