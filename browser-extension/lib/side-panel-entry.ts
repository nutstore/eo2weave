/**
 * Which surface launched the side panel.
 *
 * All three launch paths build the panel's URL independently, and without this
 * value they produce a byte-identical one — so the panel's web app (where
 * analytics reports from) cannot tell them apart. The value travels as the
 * `entry` query parameter and is reported as `entry_type` on
 * `eo2weave_sidebar_open`.
 *
 * Adding a fourth entry point means adding it here AND in the web app's
 * `SIDE_PANEL_ENTRY_VALUES` allow-list; an unknown value is reported as absent
 * rather than passed through, so a typo cannot invent a new category.
 */
export type SidePanelEntry =
  /** The floating "怡氧®AI" button injected into third-party pages. */
  | 'floating_btn'
  /** The extension's toolbar popup CTA. */
  | 'extension_popup'
  /** An `a[data-creatorweave-open]` link on one of our own pages. */
  | 'site_link'
