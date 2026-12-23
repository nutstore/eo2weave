/**
 * CopyIconButton - Icon-only copy button with visual feedback.
 *
 * Shows a copy icon that changes to a checkmark briefly after successful copy.
 * Designed for tool call panels where users want quick copying of parameters
 * and results for debugging and sharing.
 */

import { useState } from 'react'
import { Copy, Check } from 'lucide-react'
import { useT } from '@/i18n'

interface CopyIconButtonProps {
  /** Content to copy to clipboard */
  content: string
  /** Optional CSS class name */
  className?: string
  /** Icon size class, defaults to "w-3 h-3" */
  iconSize?: string
}

export function CopyIconButton({ content, className, iconSize = 'w-3 h-3' }: CopyIconButtonProps) {
  const t = useT()
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch (error) {
      console.error('Failed to copy:', error)
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`inline-flex items-center justify-center rounded p-1 text-neutral-400 transition-colors hover:bg-neutral-100 hover:text-neutral-600 ${className || ''}`}
      title={copied ? t('common.copied') : t('common.copy')}
      aria-label={copied ? t('common.copied') : t('common.copy')}
    >
      {copied ? <Check className={iconSize} /> : <Copy className={iconSize} />}
    </button>
  )
}
