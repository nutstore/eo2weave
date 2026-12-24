import {
  useCallback,
  useEffect,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
  lazy,
  Suspense,
  type ReactNode,
} from 'react'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'
import HardBreak from '@tiptap/extension-hard-break'
import History from '@tiptap/extension-history'
import Mention from '@tiptap/extension-mention'
import { findAgentMentionCandidates } from '@/agent/agent-mention'
import { FileMention, type FileMentionItem } from './FileMentionExtension'
import { SlashCommandExtension, type SlashCommandItem } from './SlashCommandExtension'
import { QuoteBlock, quoteBlockContent, quoteBlockToText } from './QuoteBlockExtension'
import { resolveSlashCommandDescription } from '@/skills/slash-command-registry'
import { Icon } from '@/components/icons/hgi'
import { ComposerAddMenu } from './ComposerAddMenu'
import { useT } from '@/i18n'
import { useI18nStore } from '@/i18n/store'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@creatorweave/ui'
import { useAssetStore } from '@/store/asset.store'
import { extractDroppedFiles } from '@/lib/dragdrop'
import { Lightbox } from './Lightbox'
import { MarkdownContent } from './MarkdownContent'
import { formatBytes as formatFileSize } from '@/lib/utils'
import { toast } from 'sonner'
import { FileIcon as WorkspaceFileIcon } from '@/lib/file-icons'
import { ErrorBoundary } from '@/components/error/ErrorBoundary'

const TextAttachmentPreview = lazy(() => import('@/components/agent/TextAttachmentPreview'))

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AgentMentionCandidate {
  id: string
  name?: string
}

export interface AgentRichInputValue {
  text: string
  mentionedAgentIds: string[]
}

export interface AgentInfo {
  id: string
  name?: string
}

/** Imperative handle exposed by AgentRichInput via forwardRef */
export interface AgentRichInputHandle {
  focus: () => void
  /** Programmatically replace the editor content (e.g. quick-chip prefill). */
  setText: (text: string) => void
  /**
   * Append a quoted selection after the existing draft, leaving the caret
   * in a fresh paragraph below it.
   */
  insertQuote: (lines: string[]) => void
  /**
   * Merge a `#` reference chip (fileMention node) into the existing draft.
   * Used by "reference in chat" from outside the composer (sidebar root rows);
   * like insertQuote it appends instead of replacing the user's text.
   * Returns false when the editor is not attached yet (the caller may retry).
   */
  insertMention: (item: { path: string; name?: string }) => boolean
}

interface AgentRichInputProps {
  ariaLabel?: string
  placeholder: string
  disabled?: boolean
  resetToken?: number
  /** Initial text to populate the editor with (e.g. restored draft). */
  initialText?: string
  /** Called after initialText has been successfully injected into the editor. */
  onDraftRestored?: () => void
  agents: AgentMentionCandidate[]
  onSubmit: () => void
  onChange: (value: AgentRichInputValue) => void
  /** Async file search callback for # file mention. */
  onSearchFiles?: (query: string) => Promise<FileMentionItem[]>
  /** Called when IME composition starts/ends — lets the parent suppress search during composition. */
  onSetIsComposing?: (composing: boolean) => void
  /** Whether the agent is currently processing (running). */
  isProcessing?: boolean
  /** Called when user presses Escape while the agent is processing. */
  onCancel?: () => void
  // Agent selector props
  activeAgentId: string | null
  allAgents: AgentMentionCandidate[]
  onSetActiveAgent: (id: string) => Promise<void>
  onCreateAgent: (id: string) => Promise<AgentInfo | null>
  onDeleteAgent: (id: string) => Promise<boolean>
  /** Slash command callback (e.g. 'compact'). */
  onSlashCommand?: (command: string) => void
  /** Send / stop button state + callbacks.
   *  The toolbar owns the send button so the whole composer moves as one unit.
   *  When omitted the toolbar's send button is hidden (tests / minimal usage). */
  sendState?: {
    /** True while the agent is processing (button shows Stop). */
    isProcessing: boolean
    /** True when there is nothing to send (empty input). */
    isSendDisabled: boolean
    onSend: () => void
    onCancel: () => void
    sendTitle: string
    cancelTitle: string
  }
  /** Optional action rendered next to the attachment button in the toolbar. */
  leadingAccessory?: ReactNode
  /**
   * Captures the current page as an image attachment, surfaced as a "+" menu
   * item. Omitted when the model cannot accept images or the page-action bridge
   * is unavailable.
   */
  onCapturePage?: () => void
  /** Optional controls rendered immediately before the send/stop button. */
  beforeSendAccessory?: ReactNode
  /**
   * Run-configuration pills (folder / agent / mode / disk policy), rendered in
   * the muted footer tray inside the composer's outer shell. The tray shares
   * the shell's border/radius (the white input card's rounded bottom corners
   * sit over it), so the split reads as one control surface rather than a
   * detached second toolbar.
   */
  footerPills?: ReactNode
}

// ---------------------------------------------------------------------------
// Suggestion dropdown – imperative handle so the Mention extension can
// drive keyboard navigation without extra React state wiring.
// ---------------------------------------------------------------------------

interface SuggestionDropdownHandle {
  onKeyDown: (event: KeyboardEvent) => boolean
}

interface SuggestionDropdownProps<T> {
  items: T[]
  getItemKey: (item: T) => string
  onSelect: (item: T) => void
  renderItem: (item: T, isSelected: boolean) => React.ReactNode
  width?: string // default 'w-72'
  selectedColor?: string // default 'bg-primary-50 text-primary-700 dark:bg-primary-100/40 dark:text-primary-700'
  /** Optional grouping: items are rendered under sticky headers keyed by
   *  the returned group label (in items order — sort before passing in). */
  groupBy?: (item: T) => string
}

const SuggestionDropdown = forwardRef(function SuggestionDropdown<T>(
  {
    items,
    getItemKey,
    onSelect,
    renderItem,
    width = 'w-72',
    selectedColor = 'bg-primary-50 text-primary-700 dark:bg-primary-900/40 dark:text-primary-300',
    groupBy,
  }: SuggestionDropdownProps<T>,
  ref: React.Ref<SuggestionDropdownHandle>
) {
  const [selectedIndex, setSelectedIndex] = useState(0)
  const selectedRef = useRef(0)
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  const selectItem = useCallback(
    (index: number) => {
      const item = items[index]
      if (item) onSelect(item)
    },
    [items, onSelect]
  )

  useEffect(() => {
    setSelectedIndex(0)
    selectedRef.current = 0
  }, [items])

  // Scroll the selected item into view when navigating with arrow keys
  useEffect(() => {
    const container = scrollContainerRef.current
    if (!container) return
    const selectedEl = container.querySelector<HTMLElement>(`[data-idx="${selectedIndex}"]`)
    if (selectedEl) {
      selectedEl.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedIndex])

  useImperativeHandle(ref, () => ({
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'ArrowUp') {
        setSelectedIndex((idx) => {
          const next = Math.max(0, idx - 1)
          selectedRef.current = next
          return next
        })
        return true
      }
      if (event.key === 'ArrowDown') {
        setSelectedIndex((idx) => {
          const max = Math.max(items.length - 1, 0)
          const next = idx >= max ? max : idx + 1
          selectedRef.current = next
          return next
        })
        return true
      }
      if (event.key === 'Enter') {
        if (items.length === 0) return true // prevent accidental submit
        selectItem(selectedRef.current)
        return true
      }
      return false
    },
  }))

  if (items.length === 0) return null

  return (
    <div
      role="listbox"
      aria-label="Suggestions"
      className={`absolute bottom-full left-0 z-20 mb-2 ${width} overflow-hidden rounded-lg border border-border bg-card shadow-lg`}
    >
      <div ref={scrollContainerRef} className="max-h-96 overflow-y-auto py-1">
        {items.map((item, idx) => {
          const selected = idx === selectedIndex
          const group = groupBy?.(item) ?? null
          const showGroupHeader =
            group !== null && (idx === 0 || groupBy?.(items[idx - 1]) !== group)
          return (
            <div key={getItemKey(item)}>
              {showGroupHeader && (
                <div className="sticky top-0 z-10 bg-card px-3 py-1 text-[11px] font-medium uppercase tracking-wide text-neutral-400 dark:text-neutral-500">
                  <span className="not-italic">{group}</span>
                </div>
              )}
              <button
                data-idx={idx}
                type="button"
                role="option"
                aria-selected={selected}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors ${
                  selected
                    ? selectedColor
                    : 'hover:bg-neutral-100 dark:text-foreground dark:hover:bg-neutral-800'
                }`}
                onMouseDown={(e) => {
                  e.preventDefault()
                  selectItem(idx)
                }}
              >
                {renderItem(item, selected)}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}) as <T>(
  props: SuggestionDropdownProps<T> & { ref?: React.Ref<SuggestionDropdownHandle> }
) => React.ReactElement | null

// ---------------------------------------------------------------------------
// Input history (terminal-style ↑/↓ navigation)
// ---------------------------------------------------------------------------

const INPUT_HISTORY_KEY = 'creatorweave:input-history'
const MAX_HISTORY = 50

function loadInputHistory(): string[] {
  try {
    const raw = localStorage.getItem(INPUT_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((x) => typeof x === 'string').slice(-MAX_HISTORY)
      : []
  } catch {
    return []
  }
}

function saveInputHistory(history: string[]): void {
  try {
    localStorage.setItem(INPUT_HISTORY_KEY, JSON.stringify(history.slice(-MAX_HISTORY)))
  } catch {
    // ignore quota / serialization errors — history is best-effort
  }
}

/** Append a sent message to history (dedup consecutive duplicates). */
function appendToHistory(history: string[], text: string): string[] {
  const trimmed = text.trim()
  if (!trimmed) return history
  const last = history[history.length - 1]
  if (last === trimmed) return history
  const next = [...history, trimmed].slice(-MAX_HISTORY)
  saveInputHistory(next)
  return next
}

// ---------------------------------------------------------------------------
// Helpers – extract plain text & mention IDs from editor document
// ---------------------------------------------------------------------------

/**
 * Walk the ProseMirror document and produce a plain-text string where each
 * mention node is rendered as `@<id>`.  This keeps the output compatible
 * with the downstream `extractFirstMentionedAgentId` / regex-based consumers.
 */
export function getPlainText(editor: Editor): string {
  const { doc } = editor.state
  const lines: string[] = []
  let lineBuf = ''

  doc.descendants((node) => {
    if (node.isText) {
      lineBuf += node.text ?? ''
    } else if (node.type.name === 'mention') {
      const id = node.attrs.id ?? ''
      // Downstream regex `extractFirstMentionedAgentId` requires a space or
      // line-start before `@`.  Ensure we never produce bare `foo@bar`.
      if (id && lineBuf.length > 0 && !/[\s\n]$/.test(lineBuf)) {
        lineBuf += ' '
      }
      lineBuf += `@${id}`
    } else if (node.type.name === 'fileMention') {
      const path = node.attrs.path ?? ''
      if (path && lineBuf.length > 0 && !/[\s\n]$/.test(lineBuf)) {
        lineBuf += ' '
      }
      lineBuf += `#${path}`
    } else if (node.type.name === 'hardBreak') {
      lineBuf += '\n'
    } else if (node.type.name === 'quoteBlock') {
      // Serialize the quote card back into markdown blockquote text: the model
      // receives the quote in-band, never as structured metadata.
      if (lineBuf) {
        lines.push(lineBuf)
        lineBuf = ''
      }
      // Blank lines prevent surrounding prose from becoming part of the quote
      // through Markdown's lazy continuation rules.
      if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('')
      lines.push(quoteBlockToText(node), '')
      return false
    } else if (node.type.isBlock && lineBuf) {
      lines.push(lineBuf)
      lineBuf = ''
    }
  })
  if (lineBuf) lines.push(lineBuf)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines.join('\n')
}

function getMentionedAgentIds(editor: Editor): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'mention') {
      const id: string | undefined = node.attrs.id
      if (id && id !== 'default' && !seen.has(id)) {
        seen.add(id)
        ids.push(id)
      }
    }
  })
  return ids
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// AgentRichInput
// ---------------------------------------------------------------------------

export const AgentRichInput = forwardRef<AgentRichInputHandle, AgentRichInputProps>(
  function AgentRichInput(
    {
      ariaLabel,
      placeholder,
      disabled = false,
      resetToken = 0,
      initialText,
      onDraftRestored,
      agents,
      onSubmit,
      onChange,
      onSearchFiles,
      onSetIsComposing,
      isProcessing,
      onCancel,
      onSlashCommand,
      sendState,
      leadingAccessory,
      beforeSendAccessory,
      footerPills,
      onCapturePage,
    }: AgentRichInputProps,
    ref
  ) {
    const t = useT()
    // Subscribed directly (like WelcomeScreen) so a locale switch re-renders the
    // slash-command descriptions; `useT` already re-subscribes for its own keys.
    const locale = useI18nStore((state) => state.locale)
    const [lightboxSrc, setLightboxSrc] = useState<string | null>(null)
    const [textPreviewFile, setTextPreviewFile] = useState<File | null>(null)
    const textPreviewTriggerRef = useRef<HTMLButtonElement | null>(null)
    // Markdown preview: rendered in a Lightbox (children mode) when the user
    // clicks a .md attachment chip before sending.
    const [mdPreviewContent, setMdPreviewContent] = useState<{ name: string; text: string } | null>(
      null
    )
    const [mdPreviewLoading, setMdPreviewLoading] = useState(false)
    const [isDragOver, setIsDragOver] = useState(false)
    /** True while dropped folders are being expanded into files. */
    const [isExtractingDropped, setIsExtractingDropped] = useState(false)

    // ---- Input history navigation (↑/↓) ------------------------------------
    const [inputHistory, setInputHistory] = useState<string[]>(() => loadInputHistory())
    const inputHistoryRef = useRef(inputHistory)
    useEffect(() => {
      inputHistoryRef.current = inputHistory
    }, [inputHistory])
    /** null = not navigating history; otherwise an index into inputHistory. */
    const navIndexRef = useRef<number | null>(null)
    /** True while we are programmatically setting editor content (history nav) —
     *  used to avoid resetting navIndex in onUpdate for programmatic changes. */
    const isProgrammaticUpdateRef = useRef(false)

    // Asset upload state
    const fileInputRef = useRef<HTMLInputElement>(null)
    const pendingAssets = useAssetStore((s) => s.pendingAssets)
    const addFiles = useAssetStore((s) => s.addFiles)
    const removeAsset = useAssetStore((s) => s.removeAsset)

    // Handle files from file picker or drag-drop
    const handleFiles = useCallback(
      (fileList: FileList | File[]) => {
        const files = Array.from(fileList)
        if (files.length > 0) addFiles(files)
      },
      [addFiles]
    )

    /**
     * Open a modal preview of a pending markdown attachment.
     * Reads the file text, then renders it via MarkdownContent inside the
     * shared Lightbox (children mode) — mirroring the image lightbox flow.
     */
    const handlePreviewMarkdown = useCallback(async (asset: { file: File; name: string }) => {
      setMdPreviewLoading(true)
      try {
        const text = await asset.file.text()
        setMdPreviewContent({ name: asset.name, text })
      } catch {
        // best-effort — ignore read errors
      } finally {
        setMdPreviewLoading(false)
      }
    }, [])

    // Suggestion state – driven by tiptap Mention/Suggestion
    const [suggestionItems, setSuggestionItems] = useState<AgentMentionCandidate[]>([])
    const [suggestionCommand, setSuggestionCommand] = useState<
      ((item: { id: string }) => void) | null
    >(null)
    const suggestionDropdownRef = useRef<SuggestionDropdownHandle>(null)
    const agentSuggestionQueryRef = useRef<string | null>(null)
    // Refs for accessing latest suggestion state inside editorProps.handleKeyDown (avoids stale closures)
    const suggestionItemsRef = useRef<AgentMentionCandidate[]>([])
    const suggestionCommandRef = useRef<((item: { id: string }) => void) | null>(null)
    useEffect(() => {
      suggestionItemsRef.current = suggestionItems
    }, [suggestionItems])
    useEffect(() => {
      suggestionCommandRef.current = suggestionCommand
    }, [suggestionCommand])

    // File suggestion state – driven by tiptap FileMention/Suggestion
    const [fileSuggestionItems, setFileSuggestionItems] = useState<FileMentionItem[]>([])
    const [fileSuggestionCommand, setFileSuggestionCommand] = useState<
      ((item: FileMentionItem) => void) | null
    >(null)
    const fileSuggestionDropdownRef = useRef<SuggestionDropdownHandle>(null)
    // Refs for accessing latest state inside the tiptap suggestion callback (avoids stale closures)
    const fileSuggestionItemsRef = useRef<FileMentionItem[]>([])
    const fileSuggestionCommandRef = useRef<((item: FileMentionItem) => void) | null>(null)
    useEffect(() => {
      fileSuggestionItemsRef.current = fileSuggestionItems
    }, [fileSuggestionItems])
    useEffect(() => {
      fileSuggestionCommandRef.current = fileSuggestionCommand
    }, [fileSuggestionCommand])
    const fileSuggestionRangeRef = useRef<{ from: number; to: number } | null>(null)
    const fileSuggestionEditorRef = useRef<Editor | null>(null)

    // Slash command suggestion state – driven by tiptap SlashCommandExtension Suggestion
    const [slashSuggestionItems, setSlashSuggestionItems] = useState<SlashCommandItem[]>([])
    const [slashSuggestionCommand, setSlashSuggestionCommand] = useState<
      ((item: SlashCommandItem) => void) | null
    >(null)
    const slashSuggestionDropdownRef = useRef<SuggestionDropdownHandle>(null)
    const slashSuggestionItemsRef = useRef<SlashCommandItem[]>([])
    useEffect(() => {
      slashSuggestionItemsRef.current = slashSuggestionItems
    }, [slashSuggestionItems])

    const disabledRef = useRef(disabled)
    const onSubmitRef = useRef(onSubmit)
    const onChangeRef = useRef(onChange)
    const agentsRef = useRef(agents)
    const isProcessingRef = useRef(isProcessing)
    const onCancelRef = useRef(onCancel)
    const onSlashCommandRef = useRef(onSlashCommand)
    const editorRef = useRef<Editor | null>(null)

    // ---- emit value --------------------------------------------------------
    const emitValue = useCallback((editor: Editor) => {
      const text = getPlainText(editor)
      const mentionedAgentIds = getMentionedAgentIds(editor)
      onChangeRef.current({ text, mentionedAgentIds })
    }, [])

    /**
     * insertTrigger — toolbar helper for the @ / slash buttons.
     * Inserts the trigger character at the caret (or at the end when unfocused)
     * — the exact same path as typing it manually, so the corresponding tiptap
     * Suggestion popup opens. No-op before the editor instance exists (one
     * render frame after mount; not clickable in practice).
     */
    const insertTrigger = useCallback(
      (trigger: string) => {
        const ed = editorRef.current
        if (!ed || ed.isDestroyed) return
        ed.commands.focus('end')
        ed.commands.insertContent(trigger)
        emitValue(ed)
      },
      [emitValue]
    )

    // ---- ref sync ----------------------------------------------------------
    useEffect(() => {
      disabledRef.current = disabled
    }, [disabled])
    useEffect(() => {
      onSubmitRef.current = onSubmit
    }, [onSubmit])
    useEffect(() => {
      onChangeRef.current = onChange
    }, [onChange])
    useEffect(() => {
      agentsRef.current = agents
      // Suggestion only recomputes on text/selection changes. Refresh an open
      // @ query when the asynchronous project Agent catalog arrives as well.
      const query = agentSuggestionQueryRef.current
      if (query !== null) {
        const items = findAgentMentionCandidates(agents, query)
        suggestionItemsRef.current = items
        setSuggestionItems(items)
      }
    }, [agents])
    useEffect(() => {
      isProcessingRef.current = isProcessing
    }, [isProcessing])
    useEffect(() => {
      onCancelRef.current = onCancel
    }, [onCancel])
    useEffect(() => {
      onSlashCommandRef.current = onSlashCommand
    }, [onSlashCommand])

    // ---- editor -------------------------------------------------------------
    const editor = useEditor({
      immediatelyRender: false,
      editable: !disabled,
      extensions: [
        Document,
        Paragraph,
        Text,
        HardBreak,
        QuoteBlock,
        History,
        Mention.configure({
          HTMLAttributes: {
            class:
              'inline-flex items-center rounded px-1.5 py-0.5 bg-primary-100 text-primary-800 text-sm font-medium dark:bg-primary-100/60 dark:text-primary-700',
          },
          suggestion: {
            char: '@',
            decorationClass:
              'rounded bg-primary-100 text-primary-800 dark:bg-primary-100/60 dark:text-primary-700',
            items: ({ query }) => findAgentMentionCandidates(agentsRef.current, query),
            render: () => {
              return {
                onStart: (props) => {
                  agentSuggestionQueryRef.current = props.query
                  setSuggestionItems(props.items as AgentMentionCandidate[])
                  setSuggestionCommand(() => props.command)
                },
                onUpdate: (props) => {
                  agentSuggestionQueryRef.current = props.query
                  setSuggestionItems(props.items as AgentMentionCandidate[])
                  setSuggestionCommand(() => props.command)
                },
                onKeyDown: (props) => {
                  if (props.event.key === 'Escape') {
                    agentSuggestionQueryRef.current = null
                    setSuggestionItems([])
                    setSuggestionCommand(null)
                    return true
                  }
                  return suggestionDropdownRef.current?.onKeyDown(props.event) ?? false
                },
                onExit: () => {
                  agentSuggestionQueryRef.current = null
                  setSuggestionItems([])
                  setSuggestionCommand(null)
                },
              }
            },
            command: ({ editor: e, range, props }) => {
              // Insert the mention node at the @trigger range.
              // We explicitly add a trailing space so the user can keep typing
              // after the mention without the cursor sticking to the chip.
              e.chain()
                .focus()
                .insertContentAt(range, [
                  {
                    type: 'mention',
                    attrs: { id: props.id },
                  },
                  {
                    type: 'text',
                    text: ' ',
                  },
                ])
                .run()
            },
          },
        }),
        ...(onSearchFiles
          ? [
              FileMention.configure({
                onSearch: onSearchFiles,
                render: () => {
                  // Track selection index locally so Enter works even when
                  // the React dropdown hasn't rendered yet (async items).
                  let activeIdx = 0
                  /** Select a file/dir: replace the `#query` trigger with a fileMention node. */
                  const selectFile = (item: FileMentionItem) => {
                    const range = fileSuggestionRangeRef.current
                    const editorInstance = fileSuggestionEditorRef.current
                    if (range && editorInstance) {
                      editorInstance
                        .chain()
                        .focus()
                        .insertContentAt(range, [
                          {
                            type: 'fileMention',
                            attrs: {
                              path: item.path,
                              name: item.name,
                              extension: item.extension ?? '',
                            },
                          },
                          { type: 'text', text: ' ' },
                        ])
                        .run()
                    }
                    // Clear suggestion state
                    setFileSuggestionItems([])
                    setFileSuggestionCommand(null)
                    fileSuggestionItemsRef.current = []
                    fileSuggestionCommandRef.current = null
                    fileSuggestionRangeRef.current = null
                    fileSuggestionEditorRef.current = null
                  }

                  return {
                    onStart: async (props) => {
                      // items() is async → props.items may be an unresolved Promise
                      const items = await (props.items as
                        | Promise<FileMentionItem[]>
                        | FileMentionItem[])
                      setFileSuggestionItems(items as FileMentionItem[])
                      // Save a wrapped command that selects file without inserting inline node
                      setFileSuggestionCommand(() => selectFile)
                      // Sync refs immediately (before next React render) for onKeyDown access
                      fileSuggestionItemsRef.current = items as FileMentionItem[]
                      fileSuggestionCommandRef.current = selectFile
                      activeIdx = 0
                      fileSuggestionRangeRef.current = props.range
                      fileSuggestionEditorRef.current = props.editor
                    },
                    onUpdate: async (props) => {
                      const items = await (props.items as
                        | Promise<FileMentionItem[]>
                        | FileMentionItem[])
                      setFileSuggestionItems(items as FileMentionItem[])
                      setFileSuggestionCommand(() => selectFile)
                      fileSuggestionItemsRef.current = items as FileMentionItem[]
                      fileSuggestionCommandRef.current = selectFile
                      activeIdx = 0
                      fileSuggestionRangeRef.current = props.range
                      fileSuggestionEditorRef.current = props.editor
                    },
                    onKeyDown: (props) => {
                      if (props.event.key === 'Escape') {
                        setFileSuggestionItems([])
                        setFileSuggestionCommand(null)
                        fileSuggestionItemsRef.current = []
                        fileSuggestionCommandRef.current = null
                        return true
                      }
                      // Try delegating to the rendered dropdown first.
                      const dropdownResult = fileSuggestionDropdownRef.current?.onKeyDown(
                        props.event
                      )
                      if (dropdownResult) return true

                      // Fallback: if the dropdown ref is not yet mounted but we
                      // have items, handle navigation / selection ourselves so
                      // that Enter never accidentally submits the message.
                      const items = fileSuggestionItemsRef.current
                      if (items.length === 0) return false

                      if (props.event.key === 'ArrowUp') {
                        activeIdx = Math.max(0, activeIdx - 1)
                        return true
                      }
                      if (props.event.key === 'ArrowDown') {
                        activeIdx = Math.min(items.length - 1, activeIdx + 1)
                        return true
                      }
                      if (props.event.key === 'Enter') {
                        const item = items[activeIdx]
                        if (item) {
                          const cmd = fileSuggestionCommandRef.current
                          if (cmd) cmd(item)
                        }
                        return true // always consume Enter to prevent submit
                      }
                      return false
                    },
                    onExit: () => {
                      setFileSuggestionItems([])
                      setFileSuggestionCommand(null)
                      fileSuggestionItemsRef.current = []
                      fileSuggestionCommandRef.current = null
                    },
                  }
                },
              }),
            ]
          : []),
        // Slash command extension — '/' trigger for commands like /compact
        SlashCommandExtension.configure({
          onSelect: (item: SlashCommandItem) => {
            // Only echo selected command into input.
            // Actual execution happens when user explicitly sends the message.
            const ed = editorRef.current
            if (!ed) return
            // command() already deleted the '/' trigger, doc is now empty.
            // Insert command text + trailing space (space breaks Suggestion match → onExit fires).
            ed.commands.insertContent(`/${item.id} `)
            emitValue(ed)
          },
          render: () => ({
            onStart: (props: any) => {
              setSlashSuggestionItems(props.items as SlashCommandItem[])
              setSlashSuggestionCommand(() => props.command)
            },
            onUpdate: (props: any) => {
              setSlashSuggestionItems(props.items as SlashCommandItem[])
              setSlashSuggestionCommand(() => props.command)
            },
            onKeyDown: (props: any) => {
              if (props.event.key === 'Escape') {
                setSlashSuggestionItems([])
                setSlashSuggestionCommand(null)
                return true
              }
              return slashSuggestionDropdownRef.current?.onKeyDown(props.event) ?? false
            },
            onExit: () => {
              setSlashSuggestionItems([])
              setSlashSuggestionCommand(null)
            },
          }),
        }),
      ],
      editorProps: {
        attributes: {
          'aria-label': ariaLabel || placeholder,
          class:
            'min-h-[32px] max-h-[200px] overflow-y-auto whitespace-pre-wrap break-words text-sm leading-6 outline-none',
        },
        handlePaste: (_view, event, _slice) => {
          // Intercept clipboard images and add them as pending assets
          // (same flow as drag-drop / file picker).
          const files: File[] = []
          if (event.clipboardData && event.clipboardData.items) {
            for (let i = 0; i < event.clipboardData.items.length; i++) {
              const item = event.clipboardData.items[i]
              if (item.kind === 'file') {
                const file = item.getAsFile()
                if (file) {
                  // Generate a meaningful filename for clipboard images
                  // (browsers often give empty or generic names like "image.png")
                  const isImage = file.type.startsWith('image/')
                  const name =
                    file.name && file.name !== ''
                      ? file.name
                      : isImage
                        ? `clipboard-${Date.now()}.${file.type.split('/')[1] || 'png'}`
                        : `clipboard-${Date.now()}.${file.name?.split('.').pop() || 'bin'}`
                  // Wrap with corrected name if needed
                  files.push(
                    file.name === name ? file : new File([file], name, { type: file.type })
                  )
                }
              }
            }
          }
          if (files.length > 0) {
            addFiles(files)
            // Prevent default paste behaviour for file items so the editor
            // doesn't try to insert raw data or leave a blank line.
            return true
          }

          // Large-text paste: if the pasted plain text exceeds the threshold,
          // automatically convert it to a .txt file attachment instead of
          // inserting it into the editor (which would be slow and hard to edit).
          const PASTE_TEXT_THRESHOLD = 10_000 // characters
          const pastedText = event.clipboardData?.getData('text/plain') ?? ''
          if (pastedText.length > PASTE_TEXT_THRESHOLD) {
            try {
              const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
              const fileName = `pasted-text-${timestamp}.txt`
              const textFile = new File([pastedText], fileName, { type: 'text/plain' })
              addFiles([textFile])
              event.preventDefault()
              return true
            } catch {
              // Let the editor paste the original text if staging fails.
              toast.error(t('conversation.input.pasteAttachmentFailed'))
              return false
            }
          }

          // Let TipTap handle normal text/HTML paste
          return false
        },
        handleKeyDown: (_view, event) => {
          if (disabledRef.current) return false
          if (event.isComposing) return false

          // Escape — cancel agent if processing; otherwise two-step clear:
          //   1st Esc selects all (visual cue), 2nd Esc clears.
          // When a suggestion popup (@-mention or #-fileMention) is open, the
          // Suggestion plugin should handle Escape to dismiss the popup. Since
          // editorProps.handleKeyDown runs BEFORE the Suggestion plugin, we must
          // return false when a popup is open so the plugin can handle it.
          if (event.key === 'Escape') {
            // Let suggestion popups dismiss first
            const hasAgentSuggestion = suggestionItemsRef.current.length > 0
            const hasFileSuggestion = fileSuggestionItemsRef.current.length > 0
            const hasSlashSuggestion = slashSuggestionItemsRef.current.length > 0
            if (hasAgentSuggestion || hasFileSuggestion || hasSlashSuggestion) {
              return false // delegate to suggestion plugin's onKeyDown
            }
            if (isProcessingRef.current) {
              event.preventDefault()
              onCancelRef.current?.()
              return true
            }
            // Not processing — two-step clear to prevent accidental loss:
            //   1st Esc → select all (visual highlight, content intact)
            //   2nd Esc → actually clear (only when everything is selected)
            // If the user deselects in between (mouse click, arrow key, …) the
            // next Esc re-selects instead of clearing — safe by construction.
            const ed = editor // editor is in closure from useEditor
            if (ed && !ed.isEmpty) {
              event.preventDefault()
              const { from, to } = ed.state.selection
              const isAllSelected = from === 0 && to === ed.state.doc.content.size
              if (isAllSelected) {
                ed.commands.clearContent()
                // clearContent can leave a selection highlight on the now-empty
                // document — collapse caret to start for a clean state.
                ed.commands.focus('start')
                emitValue(ed)
              } else {
                ed.commands.selectAll()
              }
              return true
            }
            return false
          }

          // ArrowUp / ArrowDown — terminal-style input history navigation.
          // Fires only when no suggestion popup is open (those are guarded
          // above or handled earlier by the suggestion plugin) and only at the
          // document boundaries (top for ↑, bottom for ↓).
          if (
            event.key === 'ArrowUp' &&
            !event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey
          ) {
            // Defer to suggestion popups (@-mention / #-fileMention / slash cmd)
            // when one is open — they need arrow keys for dropdown navigation.
            if (
              suggestionItemsRef.current.length > 0 ||
              fileSuggestionItemsRef.current.length > 0 ||
              slashSuggestionItemsRef.current.length > 0
            ) {
              return false
            }
            const history = inputHistoryRef.current
            if (history.length === 0) return false
            // Guard: navigate when caret is at the document start. In ProseMirror
            // an empty `<p></p>` places the caret at pos 1 (inside the first
            // paragraph), so we treat from <= 1 as "at the top".
            const ed = editor
            if (ed && ed.state.selection.empty && ed.state.selection.from <= 1) {
              event.preventDefault()
              const nextIdx =
                navIndexRef.current === null
                  ? history.length - 1
                  : Math.max(0, navIndexRef.current - 1)
              navIndexRef.current = nextIdx
              isProgrammaticUpdateRef.current = true
              ed.commands.setContent(history[nextIdx])
              ed.commands.focus('end')
              // clearContent/setContent run their transactions synchronously in
              // TipTap, so by the next tick the onUpdate guard can be cleared.
              isProgrammaticUpdateRef.current = false
              emitValue(ed)
              return true
            }
            return false
          }
          if (
            event.key === 'ArrowDown' &&
            !event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey
          ) {
            if (
              suggestionItemsRef.current.length > 0 ||
              fileSuggestionItemsRef.current.length > 0 ||
              slashSuggestionItemsRef.current.length > 0
            ) {
              return false
            }
            const ed = editor
            // Only navigate when active and caret at the end of the doc.
            // doc.content.size counts the closing tag of the last block, so the
            // real caret-at-end position is size - 1.
            const docEnd = ed ? ed.state.doc.content.size : 0
            if (
              navIndexRef.current !== null &&
              ed &&
              ed.state.selection.empty &&
              ed.state.selection.from >= docEnd - 1
            ) {
              event.preventDefault()
              const nextIdx = navIndexRef.current + 1
              const history = inputHistoryRef.current
              isProgrammaticUpdateRef.current = true
              if (nextIdx >= history.length) {
                // Stepped past the newest entry — clear to a blank input.
                navIndexRef.current = null
                ed.commands.clearContent()
                ed.commands.focus('end')
              } else {
                navIndexRef.current = nextIdx
                ed.commands.setContent(history[nextIdx])
                ed.commands.focus('end')
              }
              isProgrammaticUpdateRef.current = false
              emitValue(ed)
              return true
            }
            return false
          }

          // Enter (without Shift) submits the message.
          // Suggestion handles its own Enter, so this only fires when the
          // suggestion popup is closed.
          if (event.key === 'Enter' && !event.shiftKey) {
            // Guard: if the agent-mention (@) suggestion popup is showing, block submit.
            // Same issue as file-mention: Suggestion plugin's onKeyDown runs AFTER
            // editorProps.handleKeyDown in ProseMirror, so we must intercept here.
            const agentItems = suggestionItemsRef.current
            if (agentItems.length > 0) {
              const handled = suggestionDropdownRef.current?.onKeyDown(event) ?? false
              if (handled) return true
              // Fallback: select first item directly
              const cmd = suggestionCommandRef.current
              if (cmd) {
                cmd(agentItems[0])
                return true
              }
            }
            // Guard: if the file-mention suggestion popup is showing, block submit.
            // The Suggestion plugin's onKeyDown runs AFTER editorProps.handleKeyDown
            // in ProseMirror, so it never gets a chance to handle Enter.  We must
            // intercept here and delegate to the dropdown's own key handler.
            const fileItems = fileSuggestionItemsRef.current
            if (fileItems.length > 0) {
              // Let the dropdown handle Enter (select current item)
              const handled = fileSuggestionDropdownRef.current?.onKeyDown(event) ?? false
              if (handled) return true
              // Fallback: select first item directly
              const cmd = fileSuggestionCommandRef.current
              if (cmd) {
                cmd(fileItems[0])
                return true
              }
            }
            // Guard: if the slash command suggestion popup is showing, block submit.
            const slashItems = slashSuggestionItemsRef.current
            if (slashItems.length > 0) {
              const handled = slashSuggestionDropdownRef.current?.onKeyDown(event) ?? false
              if (handled) return true
            }
            event.preventDefault()
            onSubmitRef.current()
            return true
          }
          return false
        },
      },
      onCreate: ({ editor: created }) => {
        emitValue(created)
      },
      onUpdate: ({ editor: updated }) => {
        // Reset history navigation when the user edits the content themselves
        // (typing / deleting / pasting). Programmatic setContent during history
        // navigation sets isProgrammaticUpdateRef to skip this reset.
        if (!isProgrammaticUpdateRef.current) {
          navIndexRef.current = null
        }
        emitValue(updated)
      },
      onFocus: () => {},
      onBlur: () => {},
    })

    useEffect(() => {
      if (!editor) return
      editor.setEditable(!disabled)
      editorRef.current = editor
    }, [disabled, editor])

    // ── Imperative handle: focus + programmatic text injection ──
    useImperativeHandle(
      ref,
      () => ({
        focus: () => editor?.commands.focus(),
        // setContent + emitValue keep the logic-layer input state (hasInput/send
        // button) in sync — same contract as the draft-restore effect below.
        setText: (text: string) => {
          if (!editor || editor.isDestroyed) return
          // setContent replaces the whole document — intentional for chip prefill
          // (we do not merge with existing user text).
          editor.commands.setContent(text)
          editor.commands.focus('end')
          emitValue(editor)
        },
        // insertQuote merges into the existing document (unlike setText): the user
        // may already be mid-sentence, and the quote must not replace their text.
        insertQuote: (lines: string[]) => {
          if (!editor || editor.isDestroyed || lines.length === 0) return
          editor
            .chain()
            .focus('end')
            .insertContent([
              { type: 'quoteBlock', content: quoteBlockContent(lines) },
              // Trailing empty paragraph so the user can comment under the quote.
              { type: 'paragraph' },
            ])
            .run()
          emitValue(editor)
        },
        // insertMention merges a `#` reference chip into the existing draft —
        // same merge-not-replace contract as insertQuote. The trailing space
        // moves the caret past the chip so the `#` suggestion stays closed.
        insertMention: ({ path, name }) => {
          if (!editor || editor.isDestroyed || !path) return false
          const inserted = editor
            .chain()
            .focus('end')
            .insertContent([
              { type: 'fileMention', attrs: { path, name: name ?? path, extension: '' } },
              { type: 'text', text: ' ' },
            ])
            .run()
          if (inserted) emitValue(editor)
          return inserted
        },
      }),
      [editor, emitValue]
    )

    // Clear only the editor when the send token changes. Attachment ownership
    // is handled by the send pipeline so later attachments are not discarded.
    // The first editor-ready effect is not a send, including under StrictMode.
    const editorInitialTokenRef = useRef<number | null>(null)
    useEffect(() => {
      if (!editor) return
      if (editorInitialTokenRef.current === null) {
        // Editor just became available — record the token it was created with.
        editorInitialTokenRef.current = resetToken
        return
      }
      if (resetToken === editorInitialTokenRef.current) return
      // Token changed since the editor instance was created → real send-reset.
      // Capture the message being sent into the input history BEFORE clearing.
      if (!editor.isEmpty) {
        const sent = getPlainText(editor)
        if (sent.trim()) {
          setInputHistory((prev) => appendToHistory(prev, sent))
        }
      }
      // Reset history navigation state for the next (empty) input.
      navIndexRef.current = null
      editor.commands.clearContent()
      emitValue(editor)
    }, [editor, emitValue, resetToken])

    // ── Restore initial text (draft) into editor ──
    // When key={convId} changes, a new editor is created. This effect injects
    // the draft text on first render. After injection, onDraftRestored clears
    // the draft so it won't be re-injected if the user manually clears the editor.
    useEffect(() => {
      if (!editor || !initialText) return
      // Only inject when editor is empty — prevents re-injection if user manually
      // clears the editor and the effect re-runs (e.g. initialText changes).
      if (editor.isEmpty) {
        editor.commands.setContent(initialText)
        emitValue(editor)
        onDraftRestored?.()
      } else {
        // PR #142 review (Sourcery, Medium): the editor already holds content
        // the user typed BEFORE this pending draft restoration was consumed.
        // Decline the restoration — typed text wins, matching the
        // restoreDraftIntoInput contract — but consume the pending-restoration
        // bookkeeping anyway. Leaving draftConvIdRef set would make the
        // unmount cleanup skip saveDraft, so switching conversations loses the
        // typed text and restores the stale stored draft on return.
        //
        // PR #142 review round 5 (Sourcery, Medium "Declined draft deletes
        // typed input"): the ORDER here is load-bearing. onDraftRestored
        // clears this conversation's draft-store entry, and the onChange
        // consumer may itself write that same entry (WelcomeScreen's
        // handleInputChange mirrors every emission into the store). Emitting
        // first would let the consumer save the typed text and then have it
        // deleted by the consuming callback's clear — unsent text lost if the
        // user leaves before another edit. So on the decline path the marker
        // is consumed BEFORE the emission: the clear can only delete the
        // stale pending draft, and the single emission afterwards (re)persists
        // the current editor value through the consumer.
        onDraftRestored?.()
        emitValue(editor)
      }
    }, [editor, initialText, emitValue, onDraftRestored])

    // ---- IME composition tracking -------------------------------------------
    // Notifies parent (ConversationView) so it can suppress file search
    // during composition — prevents pinyin letters from triggering searches.
    useEffect(() => {
      if (!editor || !onSetIsComposing) return
      const el = editor.view.dom as HTMLElement

      const start = () => onSetIsComposing(true)
      const end = () => onSetIsComposing(false)

      el.addEventListener('compositionstart', start)
      el.addEventListener('compositionend', end)
      return () => {
        el.removeEventListener('compositionstart', start)
        el.removeEventListener('compositionend', end)
      }
    }, [editor, onSetIsComposing])

    const showSuggestion = !disabled && suggestionItems.length > 0 && !!suggestionCommand
    const showFileSuggestion =
      !disabled && fileSuggestionItems.length > 0 && !!fileSuggestionCommand
    const showSlashSuggestion =
      !disabled && slashSuggestionItems.length > 0 && !!slashSuggestionCommand

    // Drag-drop handlers
    const handleDragOver = useCallback(
      (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        if (!disabled) {
          setIsDragOver(true)
          // Preload OCR worker when user drags a file over (so it's ready when dropped)
          import('@/services/ocr.service')
            .then(({ preloadOcrWorker }) => preloadOcrWorker())
            .catch(() => {})
        }
      },
      [disabled]
    )

    const handleDragLeave = useCallback((e: React.DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setIsDragOver(false)
    }, [])

    const handleDrop = useCallback(
      (e: React.DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        setIsDragOver(false)
        if (disabled) return
        // Folders cannot be read via dataTransfer.files (the browser only hands
        // over an empty placeholder). extractDroppedFiles snapshots FileSystem
        // handles synchronously and expands directories into their files.
        setIsExtractingDropped(true)
        extractDroppedFiles(e.dataTransfer)
          .then(({ files, truncated }) => {
            if (files.length > 0) handleFiles(files)
            if (truncated) {
              console.warn(
                '[AgentRichInput] dropped folder had more than 200 files; only the first 200 were attached'
              )
            }
          })
          .catch((err) => {
            console.error('[AgentRichInput] failed to extract dropped files', err)
          })
          .finally(() => setIsExtractingDropped(false))
      },
      [disabled, handleFiles]
    )

    return (
      <div
        className="relative"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* Drag overlay — stays visible (with spinner) while dropped folders
          are being expanded into files. */}
        {(isDragOver || isExtractingDropped) && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-primary-500 bg-primary-50/80 dark:bg-primary-100/30"
          >
            <div className="flex flex-col items-center gap-1 text-primary-600 dark:text-primary-700">
              {isExtractingDropped ? (
                <Icon name="loading" className="h-8 w-8 animate-spin" />
              ) : (
                <Icon name="attach" className="h-8 w-8" />
              )}
              <span className="text-sm font-medium">
                {isExtractingDropped
                  ? t('conversation.input.extractingFolder')
                  : t('conversation.input.dropFilesHere')}
              </span>
            </div>
          </div>
        )}

        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleFiles(e.target.files)
              // Reset so the same file can be selected again
              e.target.value = ''
            }
          }}
        />
        <div
          className="w-full overflow-hidden rounded-2xl border border-border bg-neutral-100 transition-all focus-within:border-primary-400 dark:bg-neutral-800/50 dark:focus-within:border-primary-500"
          style={{
            // Embossed (raised) feel to separate the composer from the message
            // area — replaces the removed border-t divider. A crisp light edge
            // on top + a soft dark drop below reads as physical elevation.
            boxShadow: [
              'inset 0 1px 0 rgba(255, 255, 255, 0.75)',
              '0 1px 2px rgba(15, 23, 42, 0.035)',
              '0 2px 6px -2px rgba(15, 23, 42, 0.06)',
            ].join(', '),
          }}
        >
          {/* White input card — sits one level above the muted footer tray.
              A soft drop shadow along its bottom edge lifts it off the tray
              so the split reads as a raised card over a recessed shelf rather
              than two flat bands. */}
          <div
            className={
              footerPills
                ? 'relative rounded-2xl bg-card shadow-[0_1px_2px_rgba(15,23,42,0.035),0_4px_8px_-4px_rgba(15,23,42,0.075)] dark:shadow-[0_1px_2px_rgba(0,0,0,0.20),0_4px_8px_-4px_rgba(0,0,0,0.26)]'
                : 'relative bg-card'
            }
          >
            {/* Editor row — clicking anywhere in the empty area focuses the editor */}
            <div
              className="relative cursor-text px-3.5 pb-1 pt-3"
              onClick={() => editor?.commands.focus()}
            >
              {editor && (
                <>
                  <EditorContent editor={editor} />

                  {/* Placeholder overlay — the toolbar below now carries the @ # /
                affordances, so only the prompt text remains here. */}
                  {editor.isEmpty && (
                    <div className="pointer-events-none absolute left-3.5 top-3 max-w-[calc(100%-2rem)] truncate text-sm text-neutral-400 dark:text-neutral-500">
                      {placeholder}
                    </div>
                  )}

                  {/* Pending asset uploads preview */}
                  {pendingAssets.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {pendingAssets.map((asset) => {
                        const isMarkdown =
                          /\.(md|markdown)$/i.test(asset.name) || asset.mimeType === 'text/markdown'
                        const isText =
                          !isMarkdown &&
                          (/\.(txt|log|csv|tsv|json|jsonl|yaml|yml|py|js|jsx|ts|tsx|css|html|xml|sh|toml|ini|conf|config|env|properties|patch|diff|sql|rs|go|java|c|h|cpp|hpp)$/i.test(
                            asset.name
                          ) ||
                            asset.mimeType.startsWith('text/') ||
                            ['application/json', 'application/xml', 'application/x-yaml'].includes(
                              asset.mimeType
                            ))
                        return (
                          <div
                            key={asset.id}
                            className="group relative flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1.5 dark:border-neutral-700 dark:bg-neutral-800"
                          >
                            {isText ? (
                              <button
                                type="button"
                                aria-label={`${t('conversation.input.previewText')}: ${asset.name}`}
                                title={t('conversation.input.previewText')}
                                onClick={(event) => {
                                  textPreviewTriggerRef.current = event.currentTarget
                                  setTextPreviewFile(asset.file)
                                }}
                                className="flex min-w-0 items-center gap-2 rounded text-left focus-visible:outline focus-visible:outline-2"
                              >
                                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-primary-50 text-primary-600 dark:bg-primary-900/30 dark:text-primary-400">
                                  <WorkspaceFileIcon filename={asset.name} className="h-4 w-4" />
                                </span>
                                <span className="min-w-0">
                                  <span className="block max-w-[140px] truncate text-xs font-medium text-neutral-600 dark:text-neutral-300">
                                    {asset.name}
                                  </span>
                                  <span className="block text-[10px] text-neutral-500 dark:text-neutral-400">
                                    {formatFileSize(asset.size)}
                                  </span>
                                </span>
                              </button>
                            ) : (
                              <>
                                {asset.previewUrl ? (
                                  <img
                                    src={asset.previewUrl}
                                    alt={asset.name}
                                    role="button"
                                    tabIndex={0}
                                    className="h-8 w-8 cursor-zoom-in rounded object-cover"
                                    onClick={() => setLightboxSrc(asset.previewUrl ?? null)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault()
                                        setLightboxSrc(asset.previewUrl ?? null)
                                      }
                                    }}
                                  />
                                ) : isMarkdown ? (
                                  <div
                                    role="button"
                                    tabIndex={0}
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded bg-primary-50 text-primary-600 transition-colors hover:bg-primary-100 dark:bg-primary-900/30 dark:text-primary-400 dark:hover:bg-primary-900/50"
                                    onClick={() => handlePreviewMarkdown(asset)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault()
                                        handlePreviewMarkdown(asset)
                                      }
                                    }}
                                    title={t('conversation.input.previewMarkdown')}
                                  >
                                    {mdPreviewLoading ? (
                                      <Icon name="loading" className="h-4 w-4 animate-spin" />
                                    ) : (
                                      <Icon name="fileText" className="h-4 w-4" />
                                    )}
                                  </div>
                                ) : (
                                  <div className="flex h-8 w-8 items-center justify-center rounded bg-neutral-200 dark:bg-neutral-700">
                                    <WorkspaceFileIcon filename={asset.name} className="h-4 w-4" />
                                  </div>
                                )}
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1">
                                    <div className="max-w-[140px] truncate text-xs font-medium text-neutral-600 dark:text-neutral-300">
                                      {asset.name}
                                    </div>
                                    {/* OCR status indicator */}
                                    {(asset.ocrStatus === 'loading' ||
                                      asset.ocrStatus === 'processing') && (
                                      <Icon
                                        name="loading"
                                        className="h-3 w-3 shrink-0 animate-spin text-primary-500"
                                      />
                                    )}
                                  </div>
                                  <div className="text-[10px] text-neutral-500 dark:text-neutral-400">
                                    {formatFileSize(asset.size)}
                                    {asset.ocrStatus === 'done' &&
                                      asset.ocrText &&
                                      ` · ${t('conversation.input.ocrSuccess')}`}
                                    {asset.ocrStatus === 'failed' &&
                                      ` · ${t('conversation.input.ocrFailed')}`}
                                    {asset.ocrStatus === 'timeout' &&
                                      ` · ${t('conversation.input.ocrTimeout')}`}
                                  </div>
                                </div>
                              </>
                            )}
                            <button
                              type="button"
                              className="shrink-0 rounded p-1 opacity-60 transition-opacity hover:bg-neutral-200 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:ring-offset-1 dark:hover:bg-neutral-600"
                              onClick={() => removeAsset(asset.id)}
                              aria-label={`Remove ${asset.name}`}
                            >
                              <Icon name="close" className="h-4 w-4" />
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Primary toolbar row — a single "+" aggregate menu on the left
            (attach · @ · # · /), send/stop on the right. High-frequency input
            actions only; run-configuration pills live in the attached footer
            tray below so this row stays quiet. */}
            <TooltipProvider delayDuration={250}>
              <div className="flex min-w-0 items-center justify-between gap-1 px-1.5 pb-2 pt-0.5">
                {/* Left group: only the "+" insert menu (and any leading
                  accessory) — run-configuration pills live in the footer. */}
                <div className="flex min-w-0 items-center gap-0.5">
                  <ComposerAddMenu
                    onAttach={() => fileInputRef.current?.click()}
                    onMentionAgent={() => insertTrigger('@')}
                    onMentionFile={onSearchFiles ? () => insertTrigger('#') : undefined}
                    onSlashCommand={() => insertTrigger('/')}
                    onCapturePage={onCapturePage}
                    disabled={disabled}
                  />
                  {leadingAccessory && (
                    <div className="flex items-center gap-0.5">{leadingAccessory}</div>
                  )}
                </div>
                {sendState && (
                  <div className="flex min-w-0 flex-1 items-center justify-end gap-1 pr-1">
                    {beforeSendAccessory && (
                      <div className="flex min-w-0 items-center gap-0.5">{beforeSendAccessory}</div>
                    )}
                    {sendState.isProcessing ? (
                      <>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="inline-flex">
                              <button
                                type="button"
                                onClick={sendState.onCancel}
                                aria-label={sendState.cancelTitle}
                                className="flex h-8 w-8 items-center justify-center rounded-xl bg-red-600 text-white shadow-sm transition-colors hover:bg-red-700"
                              >
                                <Icon
                                  name="stop"
                                  className="h-3.5 w-3.5"
                                  strokeWidth={2.5}
                                  filled
                                />
                              </button>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="top" sideOffset={6}>
                            {sendState.cancelTitle}
                          </TooltipContent>
                        </Tooltip>
                        {!sendState.isSendDisabled && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span className="inline-flex">
                                <button
                                  type="button"
                                  onClick={sendState.onSend}
                                  aria-label={sendState.sendTitle}
                                  className="flex h-8 w-8 items-center justify-center rounded-xl bg-primary-600 text-white shadow-sm transition-colors hover:bg-primary-700"
                                >
                                  <Icon name="send" className="h-4 w-4" />
                                </button>
                              </span>
                            </TooltipTrigger>
                            <TooltipContent side="top" sideOffset={6}>
                              {sendState.sendTitle}
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </>
                    ) : (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-flex">
                            <button
                              type="button"
                              onClick={sendState.onSend}
                              disabled={sendState.isSendDisabled}
                              aria-label={sendState.sendTitle}
                              data-ready={sendState.isSendDisabled ? 'false' : 'true'}
                              className="flex h-8 w-8 items-center justify-center rounded-xl bg-neutral-100 text-neutral-400 shadow-sm transition-colors hover:bg-neutral-200 disabled:cursor-not-allowed data-[ready=true]:bg-primary-600 data-[ready=true]:text-white data-[ready=true]:hover:bg-primary-700 dark:bg-neutral-800 dark:text-neutral-500 dark:hover:bg-neutral-700"
                            >
                              <Icon name="send" className="h-4 w-4" />
                            </button>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent side="top" sideOffset={6}>
                          {sendState.sendTitle}
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                )}
              </div>
            </TooltipProvider>
          </div>

          {/* Attached footer tray — run-configuration pills share the outer
              shell with the input card; no gap or separate border, so the
              composer reads as one control surface. */}
          {footerPills && (
            <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto py-1.5 pl-1 pr-2 [scrollbar-width:none] sm:gap-1 sm:pl-1.5 sm:pr-2.5 [&::-webkit-scrollbar]:hidden">
              {footerPills}
            </div>
          )}
        </div>

        {/* Mention suggestions dropdown – rendered by tiptap suggestion plugin */}
        {showSuggestion && suggestionCommand && (
          <SuggestionDropdown<AgentMentionCandidate>
            ref={suggestionDropdownRef}
            items={suggestionItems}
            getItemKey={(c) => c.id}
            onSelect={(c) => suggestionCommand?.({ id: c.id })}
            renderItem={(candidate, _selected) => (
              <>
                <span className="font-medium">@{candidate.id}</span>
                {candidate.name && candidate.name !== candidate.id && (
                  <span className="truncate pl-3 text-xs text-neutral-400 dark:text-neutral-400">
                    {candidate.name}
                  </span>
                )}
              </>
            )}
          />
        )}

        {/* File suggestions dropdown – rendered by tiptap fileMention suggestion plugin */}
        {showFileSuggestion && fileSuggestionCommand && (
          <SuggestionDropdown<FileMentionItem>
            ref={fileSuggestionDropdownRef}
            items={fileSuggestionItems}
            getItemKey={(f) => f.path}
            onSelect={(f) => fileSuggestionCommand?.(f)}
            width="w-[26rem]"
            selectedColor="bg-primary-50 text-primary-700 dark:bg-primary-100/40 dark:text-primary-700"
            renderItem={(file, _selected) => (
              <>
                <span className="mt-0.5 shrink-0 text-neutral-500 dark:text-neutral-500">
                  {file.isDirectory ? (
                    <Icon name="folder" className="h-3.5 w-3.5" />
                  ) : (
                    <Icon name="file" className="h-3.5 w-3.5" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium leading-5">{file.name}</div>
                  <div className="truncate text-[11px] leading-4 text-neutral-500 dark:text-neutral-500">
                    {file.path}
                    {file.isDirectory ? '/' : ''}
                  </div>
                </div>
                {!file.isDirectory && file.extension && (
                  <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] text-neutral-400 dark:bg-neutral-800 dark:text-neutral-400">
                    .{file.extension}
                  </span>
                )}
              </>
            )}
          />
        )}

        {/* Slash command suggestions dropdown – rendered by tiptap SlashCommandExtension.
          Builtin commands (source='builtin') and skill commands are visually
          grouped: builtin first with a "Built-in" header, then "Skills". */}
        {showSlashSuggestion && slashSuggestionCommand && (
          <SuggestionDropdown<SlashCommandItem>
            ref={slashSuggestionDropdownRef}
            items={[...slashSuggestionItems].sort((a, b) => {
              // builtin first, skills after (stable within group)
              if (a.source !== b.source) return a.source === 'builtin' ? -1 : 1
              return 0
            })}
            getItemKey={(cmd) => cmd.id}
            onSelect={(cmd) => slashSuggestionCommand?.(cmd)}
            width="w-auto"
            groupBy={(cmd) =>
              cmd.source === 'skill'
                ? t('conversation.input.slashCommands.groupSkill')
                : t('conversation.input.slashCommands.groupBuiltin')
            }
            renderItem={(cmd, _selected) => (
              <span className="text-neutral-700 dark:text-neutral-300">
                /{cmd.id}
                <span className="ml-2 text-neutral-500 dark:text-neutral-500">
                  {cmd.source === 'builtin'
                    ? t(`conversation.input.slashCommands.${cmd.label}.description`)
                    : resolveSlashCommandDescription(cmd, locale)}
                </span>
                {cmd.source === 'skill' && (
                  <span className="ml-2 shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[11px] text-neutral-400 dark:bg-neutral-800 dark:text-neutral-400">
                    {t('conversation.input.slashCommands.groupSkill')}
                  </span>
                )}
              </span>
            )}
          />
        )}

        {/* Lightbox overlay for click-to-enlarge images */}
        {lightboxSrc && <Lightbox src={lightboxSrc} onClose={() => setLightboxSrc(null)} />}

        {textPreviewFile && (
          <ErrorBoundary
            fallback={
              <Lightbox onClose={() => setTextPreviewFile(null)}>
                <div role="alert" className="rounded bg-white p-4 text-sm dark:bg-neutral-900">
                  {t('conversation.input.textPreviewUnavailable')}{' '}
                  <button
                    type="button"
                    onClick={() => setTextPreviewFile(null)}
                    className="underline"
                  >
                    {t('conversation.input.closePreview')}
                  </button>
                </div>
              </Lightbox>
            }
          >
            <Suspense
              fallback={
                <Lightbox onClose={() => setTextPreviewFile(null)}>
                  <div role="status" className="rounded bg-white p-4 text-sm dark:bg-neutral-900">
                    {t('conversation.input.loadingPreview')}
                  </div>
                </Lightbox>
              }
            >
              <TextAttachmentPreview
                file={textPreviewFile}
                onClose={() => setTextPreviewFile(null)}
                onRestoreFocus={() => textPreviewTriggerRef.current?.focus()}
              />
            </Suspense>
          </ErrorBoundary>
        )}

        {/* Markdown preview overlay for .md attachments (before send) */}
        {mdPreviewContent && (
          <Lightbox onClose={() => setMdPreviewContent(null)}>
            <div className="flex h-[90vh] w-[min(90vw,860px)] flex-col overflow-hidden rounded-lg bg-white shadow-2xl dark:bg-neutral-900">
              <div className="flex items-center justify-between border-b border-neutral-200 px-4 py-2 dark:border-neutral-700">
                <span className="truncate text-sm font-medium text-neutral-700 dark:text-neutral-200">
                  {mdPreviewContent.name}
                </span>
                <button
                  type="button"
                  onClick={() => setMdPreviewContent(null)}
                  className="rounded p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-300"
                  aria-label="Close"
                >
                  <Icon name="close" className="h-4 w-4" />
                </button>
              </div>
              <div className="flex-1 overflow-auto px-6 py-4 text-sm leading-relaxed text-neutral-800 dark:text-neutral-100">
                <MarkdownContent content={mdPreviewContent.text} allowHtml />
              </div>
            </div>
          </Lightbox>
        )}
      </div>
    )
  }
)
