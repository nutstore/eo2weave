/**
 * Hugeicons facade — the single place the app talks to the icon set.
 *
 * Why a facade instead of importing `@hugeicons/core-free-icons` directly:
 *
 *   1. Call sites stay library-agnostic. Swapping icon packs (or pinning a
 *      different Hugeicons release) is a one-file change, not a 188-file sweep.
 *   2. Naming is normalized. Hugeicons ships `InformationCircleIcon` (not
 *      `InfoCircleIcon`), `Delete02Icon` (not `Trash2Icon`), `Alert02Icon`
 *      (not `AlertTriangleIcon`) — the facade hides those asymmetries behind
 *      semantic names, so call sites read the same as the lucide code they
 *      replace.
 *   3. Size/stroke defaults live here. Hugeicons' own default is `size=24`
 *      with no stroke width; our design system uses 16px UI glyphs at
 *      strokeWidth 1.5. Centralizing that keeps icons visually consistent.
 *
 * Usage:
 *
 *   <Icon name="at" className="h-4 w-4" />
 *
 * `className` sizing (`h-4 w-4`) wins over the `size` prop because Tailwind's
 * width/height utilities beat the SVG presentation attributes — this matches
 * how the existing lucide call sites are written, so a swap is mechanical.
 *
 * License: Hugeicons free Stroke Rounded set, MIT. See
 * LICENSES/Hugeicons-MIT.md in the design hand-off bundle.
 */

import { forwardRef } from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import type { IconSvgElement } from '@hugeicons/react'
import {
  Add01Icon,
  AiBrain02Icon,
  Alert02Icon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUp02Icon,
  ArrowUpRight01Icon,
  AtIcon,
  Attachment01Icon,
  BookOpen01Icon,
  Brain02Icon,
  BubbleChatAddIcon,
  Cancel01Icon,
  CircleCheckIcon,
  CircleIcon,
  Clock01Icon,
  CommandIcon,
  Copy01Icon,
  CloudIcon,
  Cursor01Icon,
  Delete02Icon,
  Download01Icon,
  Edit02Icon,
  File01Icon,
  FileEmpty02Icon,
  FileTextIcon,
  Folder01Icon,
  FolderOpenIcon,
  HashtagIcon,
  HistoryIcon,
  Image02Icon,
  InboxDownloadIcon,
  InformationCircleIcon,
  Layout01Icon,
  LayoutAlignLeftIcon,
  Loading03Icon,
  LockKeyIcon,
  Menu01Icon,
  MoreHorizontalCircle01Icon,
  PencilEdit02Icon,
  PieChartIcon,
  PlayIcon,
  RefreshIcon,
  ScanEyeIcon,
  Search02Icon,
  Settings02Icon,
  SparklesIcon,
  SquareCheckIcon,
  SquareIcon,
  Tick02Icon,
  UserIcon,
  ViewIcon,
  VisionIcon,
  WifiNoSignalIcon,
} from '@hugeicons/core-free-icons'

/**
 * Semantic icon names used by the app. Keys are deliberately short and
 * intent-based ("send", "stop", "attach") rather than glyph-based, so a
 * future glyph swap does not rename call sites.
 */
const ICONS = {
  // ── Composer toolbar ──────────────────────────────────────────────────
  add: Add01Icon,
  attach: Attachment01Icon,
  at: AtIcon,
  hashtag: HashtagIcon,
  command: CommandIcon,
  image: Image02Icon,
  send: ArrowUp02Icon,
  stop: SquareIcon,
  loading: Loading03Icon,
  close: Cancel01Icon,
  check: Tick02Icon,
  chevronDown: ArrowDown01Icon,
  chevronRight: ArrowRight01Icon,
  chevronLeft: ArrowLeft01Icon,
  externalLink: ArrowUpRight01Icon,
  /** Open-book glyph used by the header docs entry (design: book-open-01). */
  book: BookOpen01Icon,

  // ── Files & workspace ─────────────────────────────────────────────────
  file: File01Icon,
  fileText: FileTextIcon,
  fileEmpty: FileEmpty02Icon,
  folder: Folder01Icon,
  folderOpen: FolderOpenIcon,
  download: Download01Icon,
  inboxDownload: InboxDownloadIcon,
  copy: Copy01Icon,
  cloud: CloudIcon,
  cursor: Cursor01Icon,
  history: HistoryIcon,
  clock: Clock01Icon,
  layout: Layout01Icon,
  layoutAlignLeft: LayoutAlignLeftIcon,

  // ── Agent / model / capability ────────────────────────────────────────
  play: PlayIcon,
  brain: Brain02Icon,
  aiBrain: AiBrain02Icon,
  vision: VisionIcon,
  view: ViewIcon,
  scanEye: ScanEyeIcon,
  sparkles: SparklesIcon,
  pieChart: PieChartIcon,
  user: UserIcon,
  chatAdd: BubbleChatAddIcon,

  // ── Actions & status ──────────────────────────────────────────────────
  edit: Edit02Icon,
  pencilEdit: PencilEdit02Icon,
  delete: Delete02Icon,
  search: Search02Icon,
  settings: Settings02Icon,
  refresh: RefreshIcon,
  info: InformationCircleIcon,
  warning: Alert02Icon,
  circleCheck: CircleCheckIcon,
  squareCheck: SquareCheckIcon,
  circle: CircleIcon,
  menu: Menu01Icon,
  moreHorizontal: MoreHorizontalCircle01Icon,
  lockKey: LockKeyIcon,
  wifiOff: WifiNoSignalIcon,
} as const satisfies Record<string, IconSvgElement>

export type IconName = keyof typeof ICONS

export interface IconProps {
  /** Semantic icon name — see `ICONS` above. */
  name: IconName
  /** Tailwind classes. `h-4 w-4` overrides the `size` prop. */
  className?: string
  /** Fallback pixel size when no sizing class is supplied. */
  size?: number
  /**
   * Stroke width in the 24×24 viewBox. Defaults to 1.5 to match the design
   * system's UI glyphs; pass 2 for the heavier look used in dense toolbars.
   */
  strokeWidth?: number
  /**
   * Fill the glyph with `currentColor` in addition to stroking it.
   *
   * Needed where the shape itself carries meaning and a hollow outline reads
   * wrong — the composer's stop button is the canonical case: it was a solid
   * square before the migration, and a stroked outline is a different symbol
   * (".lucide-square" filled vs outlined). Optional and off by default so the
   * outline set stays the norm.
   */
  filled?: boolean
  /** Accessible label. Omit for decorative icons (rendered aria-hidden). */
  label?: string
}

/**
 * Renders a Hugeicons glyph by semantic name.
 *
 * Decorative by default: without a `label` the SVG is `aria-hidden`, which is
 * the correct default for icons sitting inside a labelled button.
 *
 * Every icon also carries `data-icon="<semantic name>"`. Tests should assert
 * that attribute rather than a library-specific class name (`.lucide-*`): the
 * class is an implementation detail of whichever pack is installed, while
 * `data-icon` is part of this facade's contract.
 */
export const Icon = forwardRef<SVGSVGElement, IconProps>(function Icon(
  { name, className, size = 16, strokeWidth = 1.5, label, filled = false },
  ref,
) {
  return (
    <HugeiconsIcon
      ref={ref}
      icon={ICONS[name]}
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      data-icon={name}
      // Only spread the `fill` prop when it is actually wanted. Passing
      // `fill={undefined}` is NOT a no-op here: HugeiconsIcon merges its props
      // as `{...defaultAttributes, ...rest}`, and `defaultAttributes` carries
      // `fill: 'none'`. An explicit `fill: undefined` in `rest` OVERWRITES that
      // `'none'`, React then omits the attribute, and the SVG falls back to the
      // SVG default fill (black) — every icon renders as a solid black block.
      {...(filled ? { fill: 'currentColor' } : {})}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
    />
  )
})
