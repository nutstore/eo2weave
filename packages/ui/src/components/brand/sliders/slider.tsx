import * as React from "react"
import * as SliderPrimitive from "@radix-ui/react-slider"

import { cn } from "@/lib/utils"

/** Thumb diameter in px — tick marks use it to align with the thumb's travel. */
const THUMB_SIZE = 16

export interface BrandSliderTick {
  /** Position on the same scale as `min`/`max`. */
  value: number
}

export interface BrandSliderProps
  extends React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root> {
  /** Callback when value changes - receives array of numbers */
  onValueChange?: (value: number[]) => void
  /**
   * Discrete stop markers, aligned with the thumb's centre at that value
   * (hence the THUMB_SIZE inset). Labels belong to the caller: stops are evenly
   * spaced, so a flex row under the track lines up without measuring.
   */
  ticks?: BrandSliderTick[]
  /** Hide the track fill — for ranges where "filled from the left" is misleading. */
  hideRange?: boolean
}

const BrandSlider = React.forwardRef<
  React.ElementRef<typeof SliderPrimitive.Root>,
  BrandSliderProps
>(({ className, children, defaultValue, value, onValueChange, ticks, hideRange, ...props }, ref) => {
  // Determine how many thumbs to render based on value/defaultValue length
  const valuesLength = value?.length ?? defaultValue?.length ?? 1

  // Normalize value to array format if needed
  const normalizedValue: number[] | undefined = React.useMemo(() => {
    if (value === undefined) return undefined
    return Array.isArray(value) ? value : [value]
  }, [value])

  // Normalize defaultValue to array format if needed
  const normalizedDefaultValue: number[] = React.useMemo(() => {
    if (defaultValue === undefined) return [50] // Default fallback
    return Array.isArray(defaultValue) ? defaultValue : [defaultValue]
  }, [defaultValue])

  // Wrap onValueChange to handle both single number and array responses
  const handleValueChange = React.useCallback(
    (values: number[]) => {
      onValueChange?.(values)
    },
    [onValueChange]
  )

  const min = props.min ?? 0
  const max = props.max ?? 100
  const span = max - min || 1
  // Thumb centres travel from THUMB_SIZE/2 to (width - THUMB_SIZE/2), so a tick
  // at ratio r sits at that same offset — otherwise the dots drift away from the
  // thumb at the ends.
  const tickLeft = (ratio: number) =>
    `calc(${THUMB_SIZE / 2}px + (100% - ${THUMB_SIZE}px) * ${ratio})`

  return (
    <SliderPrimitive.Root
      ref={ref}
      className={cn("relative flex h-5 w-full touch-none select-none items-center", className)}
      defaultValue={normalizedDefaultValue}
      value={normalizedValue}
      onValueChange={handleValueChange}
      {...props}
    >
      <SliderPrimitive.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-neutral-200/90 dark:bg-neutral-700/80">
        {!hideRange && (
          <SliderPrimitive.Range className="absolute h-full rounded-full bg-primary-600 dark:bg-primary-500" />
        )}
      </SliderPrimitive.Track>
      {ticks?.map((tick) => (
        <span
          key={tick.value}
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/90 ring-1 ring-neutral-300/70 dark:bg-neutral-900/80 dark:ring-neutral-600/70"
          style={{ left: tickLeft((tick.value - min) / span) }}
        />
      ))}
      {children || Array.from({ length: valuesLength }).map((_, i) => (
        <SliderPrimitive.Thumb
          key={i}
          className="block rounded-full border-2 border-primary-600 bg-white shadow-[0_1px_4px_rgba(15,23,42,0.18)] transition-transform duration-150 hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-600/40 focus-visible:ring-offset-2 active:scale-95 disabled:pointer-events-none disabled:opacity-50 dark:border-primary-500 dark:bg-neutral-900"
          style={{ width: THUMB_SIZE, height: THUMB_SIZE }}
        />
      ))}
    </SliderPrimitive.Root>
  )
})
BrandSlider.displayName = SliderPrimitive.Root.displayName

export { BrandSlider }
