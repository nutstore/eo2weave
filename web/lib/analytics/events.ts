/**
 * Event dictionary — the ONLY events this app may report.
 *
 * ── Adding an event ───────────────────────────────────────────────────
 * Two edits, both in this file:
 *
 *   1. Add the name + its allowed property names to
 *      `ANALYTICS_PROPERTY_ALLOW_LIST`. This is the runtime gate: a property
 *      not listed here is dropped before it reaches the SDK.
 *   2. Add a matching entry to `AnalyticsEventMap` with the property VALUE
 *      types. This is the compile-time gate: `track()` will not accept a
 *      property the allow-list does not declare.
 *
 * The two are cross-checked at compile time (see `_assertEveryEventIsTyped`
 * at the bottom), so they cannot silently drift apart.
 *
 * ── Naming rules (SDK requirements) ───────────────────────────────────
 * Lowercase letters, digits and underscores only. Never reuse an SDK-internal
 * command name (`init`, `start`, `config`, `send`, `beaconEvent`, ...) — the
 * SDK dispatches on the first argument, so a collision breaks reporting.
 *
 * ── Renaming is forbidden ─────────────────────────────────────────────
 * DataFinder aggregates by event name. Renaming splits the history in two
 * with no way to join it back. To retire an event, stop reporting it; to
 * change its meaning, add a new one.
 *
 * ── Privacy boundary ──────────────────────────────────────────────────
 * This product handles the user's local files, conversation content and
 * source code. The following must NEVER be reported, in any property:
 *
 *   - file paths, file names, folder names, project names
 *   - conversation text, prompts, model output, code snippets
 *   - API keys, tokens, account identifiers, email addresses
 *   - anything derived from the above (prompt lengths, path hashes)
 *
 * Only enums, booleans and small bounded numbers are acceptable. When a
 * property would need free-form text, report a fixed enum instead. If a value
 * genuinely must be a string (a tool id, a skill id), it is clamped to
 * ANALYTICS_STRING_PROPERTY_MAX_LENGTH by the sanitiser.
 */

/** Coarse counts. Report a bucket, never an exact user-content-derived number. */
export type Bucket = '0' | '1-2' | '3-5' | '6-10' | '11-20' | '21+'

/** Which product surface a page load belongs to. */
export type Surface = 'web' | 'side_panel' | 'pwa'

/**
 * Runtime allow-list — the single source of truth for event NAMES.
 * `AnalyticsEventName` is derived from these keys.
 *
 * Landing-page events follow the product tracking plan (`weblp_` prefix =
 * marketing site, `eo2weave_` prefix = product). Property values are the
 * documented enums verbatim; analytics is a reporting surface, not a place to
 * "improve" the product's naming.
 */
export const ANALYTICS_PROPERTY_ALLOW_LIST = {
  /**
   * The app shell became interactive for this page load.
   *
   * The activation anchor: every funnel starts here. Carries no product
   * decision — it just records that the app opened and how.
   */
  app_open: ['surface', 'has_extension', 'is_first_visit'],

  /* ── Landing page ──────────────────────────────────────────────────── */

  /** Visited the marketing home page. */
  weblp_eo2weave: ['extension_status'],

  /**
   * Chose an install route.
   *
   * Expanding the Chrome install menu is NOT an event; only an actual
   * selection is.
   */
  weblp_eo2weave_install_btn: ['button_type', 'page'],

  /** Clicked "在线使用" (or "立即使用" once the extension is detected). */
  weblp_eo2weave_use_btn: ['button_type'],

  /** Visited the WebMCP introduction page. */
  weblp_eo2weave_webmcp: [],

  /** Visited the browser-extension page. */
  weblp_eo2weave_download: [],

  /**
   * Visited the guided-tour page.
   *
   * A page visit does NOT mean the extension was installed successfully.
   */
  weblp_eo2weave_experience: ['from'],

  /** Clicked "打开豆瓣电影" on the guided-tour page. */
  weblp_eo2weave_experience_btn: [],

  /* ── Product (web app + side panel) ────────────────────────────────── */

  /**
   * The WebMCP consent dialog was actually shown.
   *
   * Reported once per display, with the hostname of the page the side panel
   * is bound to.
   */
  eo2weave_webmcp_auth: ['website_domain'],

  /** The user answered the WebMCP consent dialog. */
  eo2weave_webmcp_auth_btn: ['action'],

  /** The chat page was reached while signed out. */
  eo2weave_connect_ai: [],

  /** Chose how to connect an AI provider from the signed-out chat page. */
  eo2weave_connect_ai_btn: ['button_type'],

  /**
   * The credit-claim prompt was shown.
   *
   * The plan says "【对话页面】显示领取积分提示时上报". Product confirmed that
   * BOTH screens showing the card count as the 对话页面: ConversationView (an
   * existing conversation) and WelcomeScreen (the landing with no conversation
   * yet — which is what the side panel usually opens on). Do not "fix" this to
   * ConversationView only; that would drop the first impression of the card.
   */
  eo2weave_credit_claim: [],

  /**
   * Credits were claimed and landed.
   *
   * `credit_amount` is the amount actually credited, so a retry cannot
   * double-count.
   */
  eo2weave_credit_claim_success: ['credit_amount'],

  /** A low/empty credit notice was shown. */
  eo2weave_credit_notice: ['notice_type'],

  /** The primary button of a low/empty credit notice was clicked. */
  eo2weave_credit_notice_btn: ['notice_type'],

  /**
   * One of the 豆瓣 suggested questions was clicked.
   *
   * `question_number` is 1-based and identifies which of the three starter
   * prompts was chosen, so the plan can tell which question actually pulls
   * users into a conversation.
   */
  eo2weave_suggested_question_btn: ['question_number'],

  /** A local folder was chosen and the permission grant succeeded. */
  eo2weave_folder_auth_success: [],

  /** The extension was detected for the first time. */
  eo2weave_extension_first_start: [],

  /** The first message was sent successfully. */
  eo2weave_ai_first_request: [],

  /** A message was sent successfully. Reported at most once per day. */
  eo2weave_ai_request: [],

  /**
   * An AI connection became usable — NOT a model switch.
   *
   * The plan says "确认用户选择的 AI 连接配置生效", and each connection class
   * has its own success moment:
   *
   *   - `nutstore`      the 坚果云 AI login commit (tokens persisted, provider
   *                     registered, model selected) — lib/gateway-login.ts
   *   - `chatgpt`       the extension's authorization poll flipping
   *                     `codexOAuthRegistered` — store/extension.store.ts
   *   - `custom` / any  saving the API key — ProviderManager.handleSaveKey
   *     catalogue id
   *
   * Deliberately NOT reported from `switchProviderAndModel`: picking a model
   * out of the list is not a connection succeeding, and it fires even for a
   * provider that has no key yet.
   */
  eo2weave_ai_connect_success: ['connection_name'],

  /**
   * The side panel opened a new session, i.e. the user launched 怡氧®AI from a
   * page they were browsing.
   *
   * ── On the name ─────────────────────────────────────────────────────
   *
   * Product chose `sidebar` here, and this is the ONE deliberate exception to
   * the codebase's vocabulary: everywhere else (69 files, the launch URL's
   * `?source=side_panel`, `chrome.sidePanel`, `isSidePanelMode()`) this thing
   * is called a side panel. Do not "fix" the event name to match the code —
   * it is an analytics contract, and renaming an event after data exists is a
   * permanent break, because DataFinder cannot join the old name's history to
   * the new one.
   *
   * Microsoft's own docs record the split: the API is `sidePanel`, while
   * Edge's UI calls it a sidebar and notes that "the Chrome UI uses the term
   * side panel". So both words name the same thing; the event follows the
   * user-facing word, the code follows the API word.
   *
   * Consequence to keep in mind when reading dashboards: this product ALSO has
   * an in-app sidebar (`web/components/layout/sidebar/` — the conversation
   * list, whose copy says 展开侧栏). `eo2weave_sidebar_open` is NOT that. If the
   * two ever need to be told apart in one view, the property or the label has
   * to say so — the event name cannot.
   */
  eo2weave_sidebar_open: ['website_domain', 'entry_type'],
} as const

export type AnalyticsEventName = keyof typeof ANALYTICS_PROPERTY_ALLOW_LIST

/**
 * Compile-time property VALUE types, keyed by the same names.
 *
 * Keep this in sync with the allow-list above; the assertion at the bottom of
 * this file fails the build if an event is missing here.
 *
 * Param-less events use `NoProps` rather than `{}` or `Record<string, never>`:
 * the undeclared-property guard below relies on `keyof` being `never`, which
 * `Record<string, never>` would break (its `keyof` is `string`), and a literal
 * `{}` trips `@typescript-eslint/no-empty-object-type`.
 */
type NoProps = Record<never, never>

export interface AnalyticsEventMap {
  app_open: {
    surface: Surface
    /** True when the browser-extension bridge was reachable at startup. */
    has_extension: boolean
    /** First page load for this browser profile. */
    is_first_visit: boolean
  }

  weblp_eo2weave: {
    /**
     * Whether the browser extension was detected on this visit.
     *
     * Read from the same `useExtensionStatus` source the header uses to decide
     * between "install" and "open", so the event cannot disagree with what the
     * visitor saw. The bridge is injected by a content script at
     * `document_idle`, so a visitor whose bridge had not landed yet is reported
     * as `not_installed` — the property means "bridge present at page-view
     * time", not "extension installed, we are certain".
     *
     * The page view waits for the first status read, then reports once per
     * mount. That wait is one render — `useExtensionStatus` starts at
     * `checking` and publishes the real value from its own mount effect. It is
     * NOT deferred until a bridge that has not landed yet shows up: page views
     * are the denominator for every landing funnel, and a visitor who bounces
     * before the content script injects would otherwise be dropped from it
     * entirely. A slightly stale dimension is a smaller error than a missing
     * page view.
     */
    extension_status: 'installed' | 'not_installed'
  }

  weblp_eo2weave_install_btn: {
    button_type: 'chrome_store' | 'chrome_offline' | 'edge_install'
    /**
     * Which page the install choice was made on.
     *
     * `experience` is the guided tour's manual-install screen
     * (`/experience?from=manual`), which carries the same zip link as the
     * download page. Product approved the extra value: the click that lands a
     * visitor there already reports `page: 'download'`, so this one means
     * "re-downloaded from the manual guide", not "started installing".
     */
    page: 'home' | 'download' | 'experience'
  }

  weblp_eo2weave_use_btn: {
    button_type: 'online_use' | 'use_now'
  }

  weblp_eo2weave_webmcp: NoProps

  weblp_eo2weave_download: NoProps

  weblp_eo2weave_experience: {
    /** `from` query parameter on the guided-tour URL. */
    from: 'store' | 'manual' | 'webmcp'
  }

  weblp_eo2weave_experience_btn: NoProps

  eo2weave_webmcp_auth: {
    /**
     * Hostname of the page the side panel is bound to, e.g. `movie.douban.com`.
     *
     * The single most privacy-sensitive property in the plan: it records which
     * third-party sites the user visits. Hostname only — never a path, query,
     * or page title.
     *
     * Optional because the display event matters on its own: when the binding
     * carries no hostname we still want to know the dialog appeared, and
     * inventing a placeholder would be worse than omitting the dimension.
     */
    website_domain?: string
  }

  eo2weave_webmcp_auth_btn: {
    action: 'enable' | 'postpone'
  }

  eo2weave_connect_ai: NoProps

  eo2weave_connect_ai_btn: {
    button_type: 'login' | 'custom_config'
  }

  eo2weave_credit_claim: NoProps

  eo2weave_credit_claim_success: {
    /**
     * Credits actually credited, e.g. `400`.
     *
     * Numeric, not String as the plan wrote it. A string property can only be
     * grouped and counted in DataFinder; "average credits per claim" and any
     * distribution or percentile would be impossible. The source value
     * (`receipt.credited_credit`) is already a number, so this reports it as
     * received rather than round-tripping through a lossy conversion.
     */
    credit_amount: number
  }

  eo2weave_credit_notice: {
    notice_type: 'low' | 'empty'
  }

  eo2weave_credit_notice_btn: {
    notice_type: 'low' | 'empty'
  }

  eo2weave_suggested_question_btn: {
    /**
     * Which starter prompt was clicked, 1-based.
     *
     * Numeric, not String as the plan wrote it: the value is an ordinal index,
     * and a number keeps it sortable in DataFinder without a cast.
     */
    question_number: number
  }

  eo2weave_folder_auth_success: NoProps

  eo2weave_extension_first_start: NoProps

  eo2weave_ai_first_request: NoProps

  eo2weave_ai_request: NoProps

  eo2weave_ai_connect_success: {
    /**
     * Connection name: `nutstore`, `custom`, or a provider id such as
     * `deepseek` / `glm` / `kimi` / `minimax` / `qwen` / `openai`.
     *
     * Open-ended by design (the plan lists provider ids as examples), so the
     * type accepts any string while still autocompleting the known values.
     */
    connection_name: 'nutstore' | 'custom' | (string & {})
  }

  eo2weave_sidebar_open: {
    /**
     * Hostname of the page the panel was launched from, e.g. `movie.douban.com`.
     *
     * Same privacy contract as `eo2weave_webmcp_auth.website_domain`: bare
     * hostname only, never a path, query or page title. Optional because a
     * panel can be launched from a page whose origin does not parse (or from
     * the popup with no active tab), and a placeholder would be worse than an
     * absent dimension.
     */
    website_domain?: string

    /**
     * Which surface launched the panel.
     *
     * Without this the three entry points are indistinguishable: they build a
     * byte-identical launch URL, and the floating button and a site link even
     * share one `openSidePanelForTab` implementation. The extension now passes
     * an `entry` query parameter so the web app can report it.
     *
     * Values: `floating_btn` (the injected page button), `extension_popup`
     * (the toolbar popup CTA), `site_link` (an `a[data-creatorweave-open]`
     * link).
     *
     * Optional because an extension older than this change sends no `entry`,
     * and an unrecognised value is dropped rather than forwarded (see
     * SIDE_PANEL_ENTRY_VALUES) — a typo must not invent a category.
     */
    entry_type?: 'floating_btn' | 'extension_popup' | 'site_link'
  }
}

/** Every event name, for runtime membership checks. */
export const ANALYTICS_EVENTS = Object.keys(
  ANALYTICS_PROPERTY_ALLOW_LIST
) as ReadonlyArray<AnalyticsEventName>

/**
 * String properties are clamped to this length. Prevents a catalog-supplied
 * id from being used to smuggle a payload into the analytics pipeline.
 */
export const ANALYTICS_STRING_PROPERTY_MAX_LENGTH = 64

/* ── Compile-time guards ──────────────────────────────────────────────── */

/**
 * Fails to compile when an event exists in the allow-list but has no entry in
 * `AnalyticsEventMap`. Without this, adding an event to the allow-list alone
 * would type its props as `never` at the call site — a confusing error far
 * from the actual mistake.
 */
type UntypedEvents = Exclude<AnalyticsEventName, keyof AnalyticsEventMap>
const _assertEveryEventIsTyped: UntypedEvents extends never ? true : never = true
void _assertEveryEventIsTyped

/**
 * Fails to compile when `AnalyticsEventMap` declares a property that the
 * allow-list does not — that property would be silently dropped at runtime.
 */
type UndeclaredProps = {
  [K in AnalyticsEventName]: Exclude<
    keyof AnalyticsEventMap[K],
    (typeof ANALYTICS_PROPERTY_ALLOW_LIST)[K][number]
  >
}[AnalyticsEventName]
const _assertNoUndeclaredProps: UndeclaredProps extends never ? true : never = true
void _assertNoUndeclaredProps
