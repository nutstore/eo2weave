import type { MetadataRoute } from 'next'
import { listAllDocRoutes } from '@/lib/docs-server'

const CN_BASE = 'https://weave.eo2suite.cn'
const GLOBAL_BASE = 'https://weave.eo2suite.com'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const isCn = process.env.NEXT_PUBLIC_DEPLOY_REGION === 'cn'
  const base = isCn ? CN_BASE : GLOBAL_BASE
  const paths = ['', '/webmcp', '/download', '/experience', '/help/privacy']
  // The model registration notice is domestic-only: the international
  // deployment does not build it, so it must never declare an `en` alternate.
  if (isCn) paths.push('/help/models')
  // `/help/privacy` no longer describes equivalent policies across deployments
  // (the domestic one covers account-backed model processing, the international
  // one keeps the local-first claims), so neither page may declare the other as
  // its language alternate — same reasoning as the domestic-only notice.
  const withoutAlternates = new Set(['/help/privacy', '/help/models'])
  const pages: MetadataRoute.Sitemap = paths.map((path) => ({
    url: `${base}${path}`,
    ...(withoutAlternates.has(path)
      ? {}
      : {
          alternates: {
            languages: {
              'zh-CN': `${CN_BASE}${path}`,
              en: `${GLOBAL_BASE}${path}`,
            },
          },
        }),
    changeFrequency: path === '' ? 'weekly' : 'monthly',
    priority: path === '' ? 1 : 0.7,
  }))

  // Docs center — the largest body of product text on the site, and the pages
  // answer engines quote when asked what this product is. Enumerated from the
  // docs tree so only published pages become URLs (same source as the docs
  // route's generateStaticParams). zh pages live on the China deployment, en
  // pages on the international one, so a route declares the pair only when the
  // counterpart exists.
  const docRoutes = await listAllDocRoutes()
  const docKeys = new Set(docRoutes.map(({ path }) => path.join('/')))
  const docs: MetadataRoute.Sitemap = docRoutes.map(({ path }) => {
    const key = path.join('/')
    const [lang, ...rest] = path
    const suffix = rest.join('/')
    const otherLang = lang === 'zh' ? 'en' : lang === 'en' ? 'zh' : null
    const hasPair = otherLang !== null && docKeys.has([otherLang, ...rest].join('/'))
    return {
      url: `${base}/docs${key ? `/${key}` : ''}`,
      ...(hasPair
        ? {
            alternates: {
              languages: {
                'zh-CN': `${CN_BASE}/docs/zh${suffix ? `/${suffix}` : ''}`,
                en: `${GLOBAL_BASE}/docs/en${suffix ? `/${suffix}` : ''}`,
              },
            },
          }
        : {}),
      changeFrequency: 'monthly' as const,
      priority: 0.6,
    }
  })

  return [...pages, ...docs]
}
