import { useState } from 'react'
import type { ImageOutput } from '@creatorweave/shared/code-output'
import { Lightbox } from '../Lightbox'

/**
 * Inline view for a tool-result image output (read_image, run_code images).
 * Click opens the shared Lightbox for a full-size preview — the inline render
 * is capped at max-h-96, so large images need the overlay to be readable.
 */
export function ImageOutputView({ image, alt }: { image: ImageOutput; alt: string }) {
  const src = `data:${image.mimeType};base64,${image.data}`
  const [open, setOpen] = useState(false)
  return (
    <>
      <img
        src={src}
        alt={alt}
        className="max-h-96 max-w-full cursor-zoom-in rounded border object-contain"
        onClick={() => setOpen(true)}
      />
      {open && <Lightbox src={src} alt={alt} onClose={() => setOpen(false)} />}
    </>
  )
}
