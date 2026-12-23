import type { Metadata, Viewport } from 'next'
import Script from 'next/script'
import { BRAND_CN, BRAND_EN } from '@creatorweave/shared'
import './globals.css'
import 'sonner/dist/styles.css'
import { getAnalyticsConfig } from '@/lib/analytics/config'
import { AnalyticsBootstrap } from '@/components/AnalyticsBootstrap'

/**
 * Deployment-region locale switch — build-time inlined.
 *
 * The domestic (weave.eo2suite.cn) and international (weave.eo2suite.com)
 * sites are BUILT separately: the CN build sets NEXT_PUBLIC_DEPLOY_REGION=cn,
 * the international build sets it to `global`. next.config.mjs FAILS the
 * production build when the variable is missing or invalid, so every
 * deployment is guaranteed to carry an explicit region. Dev defaults to
 * English. Mirrors the pattern in app/help/privacy/page.tsx.
 */
const IS_CN_BUILD = process.env.NEXT_PUBLIC_DEPLOY_REGION === 'cn'

const SITE_URL = IS_CN_BUILD ? 'https://weave.eo2suite.cn' : 'https://weave.eo2suite.com'

// DataFinder analytics ships DARK: without NEXT_PUBLIC_DATAFINDER_APP_ID the
// config resolves to `enabled: false` and neither script below is rendered, so
// unconfigured and international builds make zero extra requests.
const ANALYTICS = getAnalyticsConfig()

/**
 * DataFinder bootstrap, emitted as ONE inline script.
 *
 * Two things must happen in this exact order:
 *   1. install the `window.collectEvent` queue stub, so business code can call
 *      it while the real SDK is still downloading (the SDK replays the queue);
 *   2. only then request the SDK file.
 *
 * They are one script rather than two `<Script>` tags because Next orders
 * `beforeInteractive` entries by its own rules — measured in the built HTML,
 * the external SDK was injected BEFORE the inline stub. The stub's
 * `if (!win[export_obj])` guard makes that order survivable, but it is not the
 * documented contract, so the ordering is made explicit here instead.
 *
 * `crossOrigin = 'anonymous'` is REQUIRED, not cosmetic: next.config.mjs sets
 * `Cross-Origin-Embedder-Policy: require-corp` site-wide (needed by the SQLite
 * OPFS VFS), and a no-cors script request is blocked under COEP. The CDN sends
 * `access-control-allow-origin: *` but no CORP header, so CORS mode is the only
 * variant that loads. Without it the SDK silently never arrives and every
 * event is dropped.
 */
function buildAnalyticsBootstrap(scriptSrc: string): string {
  return `(function(win, export_obj) {
    win['LogAnalyticsObject'] = export_obj;
    if (!win[export_obj]) {
        var _collect = function() {
            _collect.q.push(arguments);
        }
        _collect.q = _collect.q || [];
        win[export_obj] = _collect;
    }
    win[export_obj].l = +new Date();
  })(window, 'collectEvent');
  (function() {
    var s = document.createElement('script');
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.src = ${JSON.stringify(scriptSrc)};
    (document.head || document.documentElement).appendChild(s);
  })();`
}

// The two deployments no longer share one data story. The domestic build has
// server-side parts — account and entitlements, built-in model access, usage
// analytics — so it may claim that workspace *files* stay on the device, not
// that all data does. The international build is bring-your-own-key and keeps
// the stronger wording. See the per-deployment privacy policies under /help.
const metadataByRegion: Metadata = IS_CN_BUILD
  ? {
      title: BRAND_CN,
      description: '面向创作者的 AI 原生工作台：本地优先的文件、知识工作流与多智能体编排',
      alternates: { canonical: SITE_URL },
      openGraph: {
        type: 'website',
        siteName: BRAND_CN,
        title: `${BRAND_CN} — AI 原生创作工作台`,
        description:
          '本地优先的文件、知识工作流与多智能体编排。文件保存在用户本机，PWA 离线可用；发起任务时请求内容会发送至模型服务方（账号内置模型或您自行配置的服务商）处理。',
        url: SITE_URL,
        locale: 'zh_CN',
      },
    }
  : {
      title: BRAND_EN,
      description:
        'AI-native creator workspace with local-first files, knowledge workflows, and multi-agent orchestration',
      alternates: { canonical: SITE_URL },
      openGraph: {
        type: 'website',
        siteName: BRAND_EN,
        title: `${BRAND_EN} — AI-native creator workspace`,
        description:
          'Local-first files, knowledge workflows, and multi-agent orchestration. Your files stay on your machine; task content is sent to the model provider you configure. PWA offline-ready.',
        url: SITE_URL,
        locale: 'en_US',
      },
    }

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  // Twitter card — og:image itself is injected by the app/opengraph-image.tsx
  // file convention (region-aware via NEXT_PUBLIC_DEPLOY_REGION).
  twitter: {
    card: 'summary_large_image',
    title: IS_CN_BUILD
      ? `${BRAND_CN} — AI 原生创作工作台`
      : `${BRAND_EN} — AI-native creator workspace`,
    description: IS_CN_BUILD
      ? '本地优先的文件、知识工作流与多智能体编排。文件保存在用户本机，PWA 离线可用；发起任务时请求内容会发送至模型服务方（账号内置模型或您自行配置的服务商）处理。'
      : 'Local-first files, knowledge workflows, and multi-agent orchestration. Your files stay on your machine; task content is sent to the model provider you configure. PWA offline-ready.',
  },
  ...metadataByRegion,
  // manifest.webmanifest is generated by app/manifest.ts (force-static).
  // Icons live in public/icons (git-tracked; icon-192/icon-512 satisfy the
  // Chrome installability criteria → beforeinstallprompt + address-bar
  // install icon). Declaring them here stops browsers from auto-requesting
  // /favicon.ico, which does not exist (it previously fell into the legacy
  // [...path] catch-all and returned a server error).
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/icons/icon-128.png', sizes: '128x128', type: 'image/png' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
  },
}

// Viewport settings — restores the pre-Next PWA behaviour from the old
// Vite index.html: viewport-fit=cover is required for env(safe-area-inset-*)
// on notched devices (PWA standalone mode), and zoom is disabled to match
// the app-like input experience (double-tap zoom fights the editor UI).
// themeColor uses the brand primary baseline (--primary-500 = #4D9F98 in
// globals.css); the OS UI chrome (address bar / status bar) follows it.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: 'cover',
  themeColor: '#4D9F98',
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    // suppressHydrationWarning: browser extensions (e.g. the Tongyi assistant
    // plugin) inject attributes like data-redeviation-bs-uid / class
    // tongyi-design-pc onto <html> before React hydrates, which triggers a
    // dev-only attribute-mismatch warning we cannot fix app-side. This only
    // silences attribute diffs on <html> itself — child-tree mismatches
    // (the ones that indicate real bugs) still warn as usual.
    <html lang={IS_CN_BUILD ? 'zh-CN' : 'en'} suppressHydrationWarning>
      <body>
        {/* Schema.org structured data — machine-readable app identity for
            search engines and AI answer engines. Region-matched to the build. */}
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify(
              IS_CN_BUILD
                ? {
                    '@context': 'https://schema.org',
                    '@type': 'SoftwareApplication',
                    name: BRAND_CN,
                    // Spellings the public uses without the registration mark and
                    // the English product name, so answer engines resolve them
                    // to this entity instead of treating them as unknown names.
                    alternateName: ['怡氧AI', 'EO2Weave'],
                    sameAs: ['https://github.com/nutstore/eo2weave'],
                    applicationCategory: 'BusinessApplication',
                    operatingSystem: 'Web',
                    url: SITE_URL,
                    description:
                      '面向创作者的 AI 原生工作台：本地优先的文件、知识工作流与多智能体编排',
                    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
                  }
                : {
                    '@context': 'https://schema.org',
                    '@type': 'SoftwareApplication',
                    name: BRAND_EN,
                    alternateName: ['怡氧AI', '怡氧®AI'],
                    sameAs: ['https://github.com/nutstore/eo2weave'],
                    applicationCategory: 'BusinessApplication',
                    operatingSystem: 'Web',
                    url: SITE_URL,
                    description:
                      'AI-native creator workspace with local-first files, knowledge workflows, and multi-agent orchestration',
                    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
                  }
            ),
          }}
        />
        {/* DataFinder analytics — see buildAnalyticsBootstrap() above for why
            this is a single inline script and why crossOrigin is mandatory.
            `beforeInteractive` keeps it ahead of hydration, matching the
            guide's "as early as possible" requirement. */}
        {ANALYTICS.enabled ? (
          <Script id="datafinder-bootstrap" strategy="beforeInteractive">
            {buildAnalyticsBootstrap(ANALYTICS.scriptSrc)}
          </Script>
        ) : null}
        {/* Initialises the SDK for EVERY route, marketing pages included —
            they report their own landing events. `app_open` is owned by
            AppOpenTracker in the (app) layout, because "the workspace shell
            became interactive" is false on a marketing page. */}
        <AnalyticsBootstrap />
        {/* Capture `beforeinstallprompt` before hydration — Chrome can fire it
            long before the client-only React tree mounts, and a missed event
            is gone forever (Chrome fires it once per page load). pwa/
            install-prompt.ts adopts this buffer when its controller is built. */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "window.addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__cwInstallPromptCapture=e});",
          }}
        />
        {children}
      </body>
    </html>
  )
}
