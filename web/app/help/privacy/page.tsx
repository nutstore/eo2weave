import type { Metadata } from 'next'
import { PrivacyPage } from './PrivacyPage'

/**
 * Deployment-region locale switch — build-time inlined.
 *
 * The domestic (weave.eo2suite.cn) and international (weave.eo2suite.com)
 * sites are BUILT separately: the CN build sets NEXT_PUBLIC_DEPLOY_REGION=cn,
 * the international build sets it to `global`. next.config.mjs FAILS the
 * production build when the variable is missing or invalid, so every
 * deployment is guaranteed to carry an explicit region. Dev defaults to
 * English. The page stays statically prerenderable — no runtime hostname
 * sniffing.
 */
const IS_CN_BUILD = process.env.NEXT_PUBLIC_DEPLOY_REGION === 'cn'

const englishMetadata: Metadata = {
  title: 'Privacy Policy — EO2Weave',
  description:
    'How the EO2Weave website and browser extension process data, protect local files, and give you control over website tools.',
  alternates: {
    canonical: '/help/privacy',
  },
  // Without a page-level Open Graph block the shared layout description is used,
  // which promises local-only data and does not describe this policy.
  openGraph: {
    type: 'website',
    url: '/help/privacy',
    title: 'Privacy Policy — EO2Weave',
    description:
      'What the EO2Weave website and browser extension process, and when data leaves your device.',
  },
  // Twitter cards do NOT inherit the Open Graph block, so without this the root
  // layout's local-first description is used for this page's previews too.
  twitter: {
    card: 'summary_large_image',
    title: 'Privacy Policy — EO2Weave',
    description:
      'What the EO2Weave website and browser extension process, and when data leaves your device.',
  },
  robots: { index: true, follow: true },
}

const chineseMetadata: Metadata = {
  title: '隐私政策 — 怡氧®AI',
  description:
    '了解怡氧®AI 如何处理账号、对话与文件内容、第三方大模型及数据统计等信息，以及你如何管理个人信息。',
  alternates: {
    canonical: '/help/privacy',
  },
  openGraph: {
    type: 'website',
    url: '/help/privacy',
    title: '隐私政策 — 怡氧®AI',
    description: '了解怡氧®AI 如何处理账号、对话与文件内容、第三方大模型及数据统计等信息。',
  },
  twitter: {
    card: 'summary_large_image',
    title: '隐私政策 — 怡氧®AI',
    description: '了解怡氧®AI 如何处理账号、对话与文件内容、第三方大模型及数据统计等信息。',
  },
  robots: { index: true, follow: true },
}

export const metadata: Metadata = IS_CN_BUILD ? chineseMetadata : englishMetadata

export default function PrivacyRoute() {
  return <PrivacyPage locale={IS_CN_BUILD ? 'zh' : 'en'} />
}
