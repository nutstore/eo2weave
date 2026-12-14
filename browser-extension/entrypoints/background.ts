// Matches the page-side bridge timeout for runBoundPageAction
// (injected.content.ts sendToBridge, 300s): a queued page action abandoned by
// its caller is rejected BEFORE its executeScript starts, so an action whose
// requester has given up can never run later against the tab.
const PAGE_ACTION_QUEUE_WAIT_MS = 300_000

/**
 * Dedupe for retried page actions. A bridge timeout does NOT cancel an
 * action that already started (an in-flight executeScript cannot be
 * interrupted) — when the caller retries the same submission after a
 * timeout, the retry would queue behind the first run and execute it a
 * SECOND time, duplicating side effects.
 *
 * The key carries the CALLER-STAMPED REQUEST ID (unique per submission,
 * threaded through retries by the bridge caller's retry wrapper — see
 * page-action-request-identity.ts), never a content hash: two
 * independent submissions — even of byte-identical payloads — always get
 * different ids and never join each other. A retry of the same
 * submission (same id) gets exactly-once semantics on both sides of
 * settlement:
 *   - the first run still IN FLIGHT → the retry joins its promise;
 *   - the first run already SETTLED → the retry reads the recorded
 *     outcome from a short-TTL settled-result cache instead of
 *     re-executing. Without the cache, the classic
 *     "started-before-deadline, settled-after-caller-timeout" race
 *     would let a late retry re-run the action.
 * Settled entries expire after PAGE_ACTION_RETRY_MEMORY_MS, which covers
 * the bridge caller's ENTIRE retry horizon (first 300s window + the
 * retry's own full 300s budget + slack): a settled outcome is retained
 * for as long as a legitimate retry of that submission can still arrive,
 * so the retry replays the recorded outcome instead of re-executing the
 * action. Only after the
 * window — when the original caller's retry chain is provably dead —
 * is the entry dropped, and a same-id submission can only be a new run
 * (every submission has a unique id anyway). Actions without a
 * recognizable requestId (legacy callers) are never deduped.
 */
import {
  describeSettledOutcome,
  replayedSettledOutcome,
  pruneSettledEntries,
  PAGE_ACTION_RETRY_MEMORY_MS,
  type PageActionSettledEntry,
} from '../lib/bash-commands/browser/page-action-settled-outcome'
import {
  readDedupeRecord,
  writeDedupeRecord,
} from '../lib/bash-commands/browser/page-action-dedupe-store'
import {
  forgetTabNavigationEpoch,
  installTabNavigationEpochListener,
  navigationEpochChanged,
  tabNavigationEpoch,
} from '../lib/bash-commands/browser/page-action-navigation-epoch'

const pageActionInFlight = new Map<string, Promise<unknown>>()
/**
 * Settled outcomes by dedupe key, replayed to a late retry within the
 * retry-memory window. Entries are ENVELOPES ({status, outcome}), not
 * bare values: a rejected run caches a structured failure (never a
 * swallowed `undefined`), and a resolved-but-lost `undefined` result is
 * flagged as a corrupt entry (explicit retryable error) instead of
 * being replayed as if the action had produced `undefined`.
 */
const pageActionSettled = new Map<string, PageActionSettledEntry & { settledAt: number }>()

function prunePageActionSettled(now: number = Date.now()): void {
  pruneSettledEntries(pageActionSettled, PAGE_ACTION_RETRY_MEMORY_MS, now)
}

/**
 * Extract the caller's request identity from the action payload. The page
 * bridge caller stamps every submission with a UNIQUE `__cwRequestId` and
 * threads the same id through its own retries. Absent (legacy caller) →
 * no dedupe.
 */
function pageActionRequestId(action: unknown): string {
  if (!action || typeof action !== 'object') return ''
  const id = (action as { __cwRequestId?: unknown }).__cwRequestId
  return typeof id === 'string' && id ? id : ''
}
function pageActionDedupeKey(tabId: number, action: unknown): string {
  const requestId = pageActionRequestId(action)
  if (!requestId) return ''
  return `${tabId}:${requestId}`
}
/**
 * Remove the transport-only request-identity stamp before the action is
 * handed to the page runner — the runner must see the original shape.
 */
function stripPageActionRequestId(action: unknown): unknown {
  if (!action || typeof action !== 'object') return action
  if ((action as { __cwRequestId?: unknown }).__cwRequestId === undefined) return action
  const { __cwRequestId: _stripped, ...rest } = action as Record<string, unknown>
  return rest
}

import { relayMCPNetwork } from '../lib/mcp-network'
// ============================================================
// Background Service Worker
// ============================================================
import { installAdapterBackground } from './webmcp/adapter-background'
import { serializeError as serializeBrowserError } from '../lib/bash-commands/browser/errors'
import { runBrowserRequest, installBrowserLifecycle } from '../lib/bash-commands/browser/runtime'
import { installCdpIdleWatch } from '../lib/bash-commands/browser/cdp'
import { captureFrameLoaderId, evaluateBoundExpressionViaCdpUnlocked, isCallerDeadlineExpired as isExpired } from '../lib/bash-commands/browser/cdp-evaluate'
import { TabLockWaitTimeoutError, withTabLock } from '../lib/bash-commands/browser/cdp'
import { isCspCompileRejection } from '../lib/bash-commands/browser/csp-rejection'
import { parseBrowserCommand } from '../lib/bash-commands/browser/command'
import { discoverWebMCPToolsInCurrentWindow, installAdapterCatalog } from './webmcp/discovery'
import { invokeWebMCPTool, installAdapterInvoker } from './webmcp/invoke'
import { createTabWebMCPApi } from './webmcp/tab-api'
import { createPackageOptInHandler, handlePackageOptInRecoveryAlarm } from './webmcp/package-optin-handler'
import {
  clampPageActionDeadline,
  boundedCaptureTimeoutMs,
} from '../lib/bash-commands/browser/page-action-request-identity'
import {
  getHostAuthorizationMap,
  setHostEnabled as setWebMCPHostEnabled,
  annotateToolsWithHostAuthorization,
  filterDiagnosticsByHostAuthorization,
} from './webmcp/authorization'
import {
  streamPluginDownload,
  assertValidMcpEndpointUrl,
  fetchMcpEndpointNoRedirects,
} from './webmcp/plugin-download-transfer'
import type { WebMCPPluginDownloadPlan, WebMCPDiscoveredTool } from './webmcp/types'
import { assertPublicWebUrl, fetchPublicWebUrl, PublicUrlRefusedError } from './webmcp/public-http-guard'
import { registerTab, unregisterTab } from './webmcp/registry'
import { getRegistryEntries, entriesToDiscoveredTools } from './webmcp/registry'
import { getWebMCPNativeBridge } from './webmcp/native-bridge'
import { WEBMCP_TAB_REPORT_TYPE } from './webmcp/relay-protocol'
import {
  isSidePanelBindingId,
  isTrustedCreatorWeaveSenderUrl,
} from '@creatorweave/shared'
import { SidePanelBindingStore, type SidePanelBinding } from '../lib/side-panel-binding-store'
import { getCwWebappBaseUrl, CW_WEBAPP_APP_PATH } from '../lib/webapp-origins'
import {
  classifyExtensionDistribution,
  type ExtensionInstallType,
} from '../extension-distribution'

// Config
const CONFIG = {
  TIMEOUT_MS: 15000,              // Request timeout in ms
  MAX_BODY_SIZE: 2 * 1024 * 1024, // Max response body size (2MB)
  SEARCH_MAX_RESULTS: 20,         // Max search results
  RENDER_TIMEOUT_MS: 30000,       // Hidden tab render timeout
  RENDER_SETTLE_MS: 2000,         // Wait after 'complete' for JS to settle
};

const completedPluginDownloads = new Map<string, { completedAt: number; savedPath?: string }>()

const SIDE_PANEL_BINDINGS_STORAGE_KEY = 'cw_side_panel_bindings_v1'
const sidePanelBindings = new SidePanelBindingStore({
  async get() {
    const stored = await chrome.storage.local.get(SIDE_PANEL_BINDINGS_STORAGE_KEY)
    return (stored[SIDE_PANEL_BINDINGS_STORAGE_KEY] ?? {}) as Record<string, SidePanelBinding>
  },
  async set(bindings) {
    await chrome.storage.local.set({ [SIDE_PANEL_BINDINGS_STORAGE_KEY]: bindings })
  },
})

function rememberSidePanelBinding(bindingId: string, tabId: number): void {
  void sidePanelBindings.remember(bindingId, tabId).catch(() => {})
}

function isTrustedExtensionPageSender(
  sender: chrome.runtime.MessageSender | undefined,
): boolean {
  const extensionId = chrome.runtime.id
  if (!sender || !extensionId || sender.id !== extensionId || typeof sender.url !== 'string') {
    return false
  }
  try {
    const url = new URL(sender.url)
    return url.protocol === 'chrome-extension:' && url.hostname === extensionId
  } catch {
    return false
  }
}

function isTrustedWebMCPSender(
  sender: chrome.runtime.MessageSender | undefined,
): sender is chrome.runtime.MessageSender {
  return isTrustedExtensionPageSender(sender) || isTrustedCreatorWeaveSenderUrl(sender?.url)
}

/**
 * Resolve the tab whose page content the panel's AI should read.
 *
 * Page-context follow (user decision 2026-10-08): the PROJECT stays bound to
 * the opening tab (per-hostname project routing, settle protocol), but the
 * page CONTENT the AI reads follows the user's CURRENTLY ACTIVE tab in the
 * binding's window — users switch tabs mid-conversation and expect the AI to
 * see what they see now, not what they saw at open time.
 *
 * Fallback chain: active tab in the binding's window → the bound tab itself
 * (when the binding tab IS active, or its window is gone → null).
 *
 * SECURITY: the caller (sender trust + opaque binding id) is unchanged; we
 * only widen WHICH tab is read, never bypass the binding's existence check.
 */
async function resolvePageContextTab(
  sender: chrome.runtime.MessageSender | undefined,
  bindingId: unknown,
): Promise<number | null> {
  if (!isTrustedWebMCPSender(sender) || !isSidePanelBindingId(bindingId)) return null
  const binding = await sidePanelBindings.resolve(bindingId).catch(() => null)
  if (!binding || !Number.isSafeInteger(binding.tabId)) return null

  try {
    const boundTab = await chrome.tabs.get(binding.tabId)
    const activeTabs = await chrome.tabs.query({ active: true, windowId: boundTab.windowId })
    const activeTab = activeTabs[0]
    if (activeTab?.id && Number.isSafeInteger(activeTab.id)) {
      return activeTab.id
    }
    return binding.tabId
  } catch {
    return null
  }
}

async function resolveBoundSidePanelTab(
  sender: chrome.runtime.MessageSender | undefined,
  bindingId: unknown,
): Promise<number | null> {
  if (!isTrustedWebMCPSender(sender) || !isSidePanelBindingId(bindingId)) return null
  const binding = await sidePanelBindings.resolve(bindingId).catch(() => null)
  if (!binding || !Number.isSafeInteger(binding.tabId)) return null

  try {
    await chrome.tabs.get(binding.tabId)
    return binding.tabId
  } catch {
    return null
  }
}

async function resolveSidePanelBindingWindowId(
  sender: chrome.runtime.MessageSender | undefined,
  bindingId: unknown,
): Promise<number | null> {
  if (!isTrustedWebMCPSender(sender) || !isSidePanelBindingId(bindingId)) return null
  const binding = await sidePanelBindings.resolve(bindingId).catch(() => null)
  if (!binding || !Number.isSafeInteger(binding.tabId)) return null
  try {
    const tab = await chrome.tabs.get(binding.tabId)
    return typeof tab.windowId === 'number' ? tab.windowId : null
  } catch {
    return null
  }
}

async function isTrustedWebMCPTarget(
  sender: chrome.runtime.MessageSender | undefined,
  targetTabId: unknown,
  bindingId: unknown,
): Promise<boolean> {
  if (!isTrustedWebMCPSender(sender)) return false
  if (!Number.isSafeInteger(targetTabId) || (targetTabId as number) <= 0) return false
  try {
    const target = await chrome.tabs.get(targetTabId as number)
    if (typeof target.windowId !== 'number') return false
    if (typeof sender.tab?.windowId === 'number') {
      return target.windowId === sender.tab.windowId
    }
    const bindingWindowId = await resolveSidePanelBindingWindowId(sender, bindingId)
    return bindingWindowId !== null && target.windowId === bindingWindowId
  } catch {
    return false
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// ============================================================
// Utility functions
// ============================================================

/**
 * Fetch with timeout
 */
function fetchWithTimeout(url: string, options: any = {}): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Request timeout'));
    }, options.timeout || CONFIG.TIMEOUT_MS);

    fetch(url, { ...options, signal: controller.signal })
      .then(resolve)
      .catch(reject)
      .finally(() => clearTimeout(timer));
  });
}

/**
 * Extract real URL from DuckDuckGo redirect link
 */
function extractRealUrl(href: any) {
  if (!href) return '';
  const match = href.match(/uddg=([^&]+)/);
  if (match) return decodeURIComponent(match[1]);
  return href;
}

// ============================================================
// web_search: Multi-provider search (DuckDuckGo / Baidu)
// ============================================================

/**
 * Region detection cache. Module-level only — MV3 service workers are
 * killed after ~30s idle, so this cache is per-session. That's fine:
 * re-detection runs once per SW lifecycle (a few searches in a row
 * share the cache; the next day starts fresh).
 */
let _cachedProvider: any = null; // null = not detected yet
let _cachedProviderAt = 0;
const PROVIDER_CACHE_TTL = 24 * 60 * 60 * 1000; // 24h

/**
 * DuckDuckGo serves an anti-bot challenge page (HTTP 202) to automated-looking
 * traffic. While this flag is fresh, auto selection prefers Baidu and provider
 * detection skips the DuckDuckGo connectivity probe, so agent search bursts
 * don't keep hammering the challenge page. Short on purpose: challenges are
 * usually IP/reputation based and clear within the hour.
 */
let _ddgThrottledAt = 0;
const DDG_THROTTLE_TTL = 60 * 60 * 1000; // 1h

/** Marker text on DuckDuckGo's bot-challenge page (observed 2026-09-17). */
const DDG_CHALLENGE_MARKER = 'Unfortunately, bots use DuckDuckGo';

/**
 * Detect the best search provider for the current user.
 * Strategy: timezone hint → connectivity test → cache result.
 */
async function detectProvider() {
  // A recent bot-challenge beats any cached decision: stop hitting DuckDuckGo
  // and let Baidu serve searches until the throttle window expires.
  if ((Date.now() - _ddgThrottledAt) < DDG_THROTTLE_TTL) {
    return 'baidu';
  }

  // Return cache if still valid
  if (_cachedProvider && (Date.now() - _cachedProviderAt) < PROVIDER_CACHE_TTL) {
    return _cachedProvider;
  }

  // Step 1: timezone hint
  let hint = 'duckduckgo';
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    if (tz === 'Asia/Shanghai' || tz === 'Asia/Urumqi' ||
        tz === 'Asia/Hong_Kong' || tz === 'Asia/Taipei' ||
        tz === 'Asia/Macau') {
      hint = 'baidu';
    }
  } catch {}

  // Step 2: connectivity test (3s timeout)
  // If DDG is reachable, always prefer it (works for both CN-vpn and overseas)
  const ddgReachable = await isDuckDuckGoReachable();

  let provider;
  if (ddgReachable) {
    provider = 'duckduckgo';
  } else {
    provider = 'baidu';
  }

  _cachedProvider = provider;
  _cachedProviderAt = Date.now();
  return provider;
}

/** Quick connectivity test for DuckDuckGo */
async function isDuckDuckGoReachable() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch('https://html.duckduckgo.com/html/?q=test', {
      signal: controller.signal,
    });
    clearTimeout(timer);
    // 202/403 is the bot-challenge page, not a healthy result page.
    if (resp.status === 202 || resp.status === 403) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Search via DuckDuckGo HTML */
async function searchDuckDuckGo(query: any, limit: any) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const resp = await fetchWithTimeout(url);
  const html = await resp.text();

  // DuckDuckGo answers automated-looking traffic with a bot-challenge page
  // (HTTP 202, no result nodes). Without this check the page would parse as
  // "0 results" and hide the real cause. Mark DDG throttled so auto selection
  // prefers Baidu and detectProvider stops re-probing for a while.
  if (resp.status === 202 || resp.status === 403 || html.includes(DDG_CHALLENGE_MARKER)) {
    _ddgThrottledAt = Date.now();
    throw new Error('duckduckgo bot challenge (rate limited)');
  }
  // A successful DDG search proves the challenge window has cleared.
  _ddgThrottledAt = 0;

  const results = [];
  const blocks = html.split(/class="result\b/);

  for (let i = 1; i < blocks.length && results.length < limit; i++) {
    const block = blocks[i];

    const titleMatch = block.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/);
    const title = titleMatch
      ? titleMatch[1].replace(/<[^>]+>/g, '').trim()
      : '';

    const urlMatch = block.match(/class="result__a"[^>]*href="([^"]*)"/)
      || block.match(/href="([^"]*)"[^>]*class="result__a"/);
    const rawUrl = urlMatch ? extractRealUrl(urlMatch[1]) : '';

    const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    const snippet = snippetMatch
      ? snippetMatch[1].replace(/<[^>]+>/g, '').trim()
      : '';

    if (title && rawUrl) {
      results.push({ title, url: rawUrl, snippet });
    }
  }
  return results;
}

/** Fetch Baidu search results HTML (raw, unparsed) */
async function fetchBaiduHtml(query: any, limit: any) {
  const url = `https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=${Math.min(limit * 2, 20)}`;
  // No spoofed User-Agent: the extension's own identity is used. Baidu serves
  // /s results fine without a browser UA (verified), and an honest UA avoids
  // impersonation concerns in store review. Note: in MV3 service workers the
  // User-Agent header is browser-controlled anyway and custom values are
  // ignored by fetch (it's a forbidden header) — kept here only as Accept/A-L.
  const resp = await fetchWithTimeout(url, {
    headers: {
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
  });
  const html = await resp.text();
  return html;
}

/**
 * Search one provider without substituting another provider. Explicit callers
 * rely on this strict behavior to preserve source provenance.
 */
async function searchSingleProvider(query: any, limit: any, provider: any): Promise<any> {
  try {
    if (provider === 'baidu') {
      const html = await fetchBaiduHtml(query, limit);
      // format: 'html' tells injected.content to DOMParser this payload.
      return { ok: true, html, provider: 'baidu', format: 'html', limit };
    }

    const results = await searchDuckDuckGo(query, limit);
    return { ok: true, results, provider: 'duckduckgo' };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      results: [],
      provider,
      suggestedProvider: provider === 'baidu' ? 'duckduckgo' : 'baidu',
      reason,
      error: `${provider} is unavailable. Try ${provider === 'baidu' ? 'duckduckgo' : 'baidu'}.`,
    };
  }
}

/**
 * Automatic selection may use the alternate provider. Baidu's result count is
 * only available in the injected MAIN-world parser, so an HTML response carries
 * enough metadata for that layer to perform the final retry when needed.
 */
async function searchAuto(query: any, limit: any, primary: any) {
  const first = await searchSingleProvider(query, limit, primary);
  const attempts = [];

  if (first.ok && primary === 'baidu') {
    return {
      ...first,
      requestedProvider: primary,
      fallback: false,
      attempts: [{ provider: 'baidu', ok: true }],
      auto: true,
    };
  }

  if (first.ok && first.results.length > 0) {
    return {
      ...first,
      requestedProvider: primary,
      fallback: false,
      attempts: [{ provider: 'duckduckgo', ok: true, resultCount: first.results.length }],
      auto: true,
    };
  }

  attempts.push({
    provider: primary,
    ok: false,
    reason: first.ok ? '0 results' : first.reason || 'unavailable',
  });
  const alternate = primary === 'baidu' ? 'duckduckgo' : 'baidu';
  const second = await searchSingleProvider(query, limit, alternate);

  if (!second.ok) {
    attempts.push({ provider: alternate, ok: false, reason: second.reason || 'unavailable' });
    return {
      ok: false,
      results: [],
      error: 'All search providers exhausted',
      requestedProvider: primary,
      attempts,
    };
  }

  if (alternate === 'duckduckgo' && second.results.length === 0) {
    attempts.push({ provider: alternate, ok: false, reason: '0 results' });
    return {
      ok: false,
      results: [],
      error: 'All search providers returned no results',
      requestedProvider: primary,
      attempts,
    };
  }

  attempts.push({ provider: alternate, ok: true, ...(alternate === 'duckduckgo' ? { resultCount: second.results.length } : {}) });
  return {
    ...second,
    requestedProvider: primary,
    fallback: true,
    attempts,
    auto: true,
  };
}

async function handleSearch(message: any) {
  const { query, count = 10 } = message;
  const limit = Math.min(count, CONFIG.SEARCH_MAX_RESULTS);
  const isAuto = !message.provider || message.provider === 'auto';

  if (!isAuto) {
    const response = await searchSingleProvider(query, limit, message.provider);
    return {
      ...response,
      requestedProvider: message.provider,
      fallback: false,
      auto: false,
    };
  }

  return searchAuto(query, limit, await detectProvider());
}

// ============================================================
// web_fetch: Fetch URL content (raw HTTP)
// ============================================================

async function handleFetch(message: any) {
  const { url, method = 'GET', headers = {}, body = null, extract = 'raw' } = message;

  // The URL comes from the agent and is fetched with background privileges, so
  // it goes through the same address-space guard as plugin downloads (#157):
  // only public http(s) targets pass, redirects are NOT followed by fetch
  // itself — every hop is re-validated before the next request. A refused
  // target surfaces as a structured tool error, never a silent empty body.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.TIMEOUT_MS);

  try {
    const resp = await fetchPublicWebUrl(
      url,
      { method, headers, body },
      controller.signal,
    );
    const status = resp.status;
    const respHeaders: Record<string, string> = {};
    resp.headers.forEach((value, key) => {
      respHeaders[key] = value;
    });

    let responseBody = await resp.text();
    let truncated = false;

    // Size limit
    if (responseBody.length > CONFIG.MAX_BODY_SIZE) {
      responseBody = responseBody.substring(0, CONFIG.MAX_BODY_SIZE);
      truncated = true;
    }

    // Content extraction
    if (extract === 'text') {
      responseBody = responseBody
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    const result: any = {
      ok: resp.ok,
      status,
      headers: respHeaders,
      body: responseBody,
      // Final URL after redirects — the authoritative base for resolving
      // relative links in the body (consumed by htmlToMarkdown in
      // injected.content.ts). Using the requested URL instead would break
      // pages that redirected somewhere else (different origin/path).
      finalUrl: resp.url || url,
    };
    if (truncated) result.truncated = true;
    return result;

  } catch (err: any) {
    // A refused target (private / loopback / non-http scheme / opaque
    // redirect) and a timeout both land here: report the reason explicitly so
    // the agent sees WHY the fetch was refused instead of an empty body.
    // `refused` marks the address-space verdicts as non-retryable — the same
    // URL can never succeed.
    const message = controller.signal.aborted ? 'Request timeout' : err.message;
    const refused = !controller.signal.aborted && err?.name === 'PublicUrlRefusedError';
    return { ok: false, status: 0, error: message, ...(refused ? { refused: true } : {}) };
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================
// web_fetch_render: Fetch URL via hidden tab (full JS rendering)
// Creates a hidden browser tab, waits for the page to fully
// render (including JS execution), extracts the DOM, then
// closes the tab. Returns the rendered HTML.
// ============================================================

async function handleFetchRender(message: any) {
  const { url } = message;

  // Same address-space guard as web_fetch (#157): render mode hands the URL to
  // a real tab, so a private / loopback / non-http(s) target must be refused
  // BEFORE a tab is created — and every navigation the tab commits is
  // re-validated before its DOM is extracted below.
  let renderUrl: string;
  try {
    renderUrl = assertPublicWebUrl(url).href;
  } catch (err: any) {
    return { ok: false, status: 0, error: err.message, refused: true };
  }

  let tab: chrome.tabs.Tab | null = null;

  try {
    // Create a hidden (inactive) tab
    tab = await chrome.tabs.create({
      url: renderUrl,
      active: false,
    });

    // Wait for the tab to finish loading, with timeout
    const createdTabId = tab.id;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        // Resolve anyway — we'll try to extract what we have
        resolve();
      }, CONFIG.RENDER_TIMEOUT_MS);

      function settle() {
        chrome.tabs.onUpdated.removeListener(listener);
        clearTimeout(timeout);
      }

      function listener(tabId: any, info: any) {
        if (tabId !== createdTabId) return;
        // A redirect (or a scripted navigation) inside the tab is the render
        // path's equivalent of a fetch hop: re-validate each committed URL so
        // a public URL cannot bounce the tab into the private address space.
        // `about:blank` is the tab's pre-navigation placeholder, not a target.
        if (info.url && info.url !== 'about:blank') {
          try {
            assertPublicWebUrl(info.url);
          } catch (err: any) {
            settle();
            reject(new PublicUrlRefusedError(`Render refused: ${err.message}`));
            return;
          }
        }
        if (info.status === 'complete') {
          settle();
          resolve();
        }
      }

      chrome.tabs.onUpdated.addListener(listener);
    });

    // Extra settle time for JS frameworks to finish rendering
    await new Promise(r => setTimeout(r, CONFIG.RENDER_SETTLE_MS));

    // The tab may have been navigated after `complete` (client-side routing /
    // meta refresh): re-check the live URL before any DOM is read out.
    const liveTab = await chrome.tabs.get(createdTabId!);
    const liveUrl = !liveTab.url || liveTab.url === 'about:blank' ? renderUrl : liveTab.url;
    try {
      assertPublicWebUrl(liveUrl);
    } catch (err: any) {
      // The outer catch closes the tab and reports the structured refusal.
      throw new PublicUrlRefusedError(`Render refused: ${err.message}`);
    }

    // Extract rendered HTML from the tab
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: createdTabId! },
      func: () => {
        // Get the full rendered DOM
        const html = document.documentElement.outerHTML;

        // Also try to get the page title and meta description
        const title = document.title || '';
        const metaDesc = (document.querySelector('meta[name="description"]') as HTMLMetaElement | null)?.content || '';

        // The rendered document's actual URL (after HTTP redirects and JS
        // navigation) — used as the base for resolving relative links so the
        // Markdown pipeline pins them to the fetched page, not the app origin.
        const finalUrl = location.href;

        return { html, title, metaDesc, finalUrl };
      },
    });

    // Close the tab
    await chrome.tabs.remove(createdTabId!);
    tab = null;

    const data = result?.result;
    if (!data || !data.html) {
      return { ok: false, status: 0, error: 'Failed to extract rendered DOM' };
    }

    // The live-URL check above runs BEFORE executeScript, so a navigation that
    // commits in between would still let a private page's DOM reach the agent.
    // The injected script reports the document URL it actually read, so
    // re-validate THAT before any of the extracted content is returned (#157
    // review: extraction TOCTOU). The remaining window — a private DOM already
    // read into the worker before the check — is only closable by
    // request-level interception, which is tracked separately.
    const extractedUrl = !data.finalUrl || data.finalUrl === 'about:blank' ? liveUrl : data.finalUrl;
    try {
      assertPublicWebUrl(extractedUrl);
    } catch (err: any) {
      throw new PublicUrlRefusedError(`Render refused: ${err.message}`);
    }

    let responseBody = data.html;
    let truncated = false;

    // Size limit
    if (responseBody.length > CONFIG.MAX_BODY_SIZE) {
      responseBody = responseBody.substring(0, CONFIG.MAX_BODY_SIZE);
      truncated = true;
    }

    const response: any = {
      ok: true,
      status: 200,
      headers: {
        'content-type': 'text/html',
        'x-render-mode': 'tab',
        ...(data.title ? { 'x-page-title': data.title } : {}),
        ...(data.metaDesc ? { 'x-meta-description': data.metaDesc } : {}),
      },
      body: responseBody,
      rendered: true,
      finalUrl: data.finalUrl || url,
    };
    if (truncated) response.truncated = true;
    return response;

  } catch (err: any) {
    // Clean up tab on error
    if (tab) {
      try { await chrome.tabs.remove((tab as chrome.tabs.Tab).id!); } catch {}
    }
    // A navigation/redirect into the private address space is a policy
    // verdict, not a transient render failure: report it as such (#157).
    if (err?.name === 'PublicUrlRefusedError') {
      return { ok: false, status: 0, error: err.message, refused: true };
    }
    return { ok: false, status: 0, error: `Render failed: ${err.message}` };
  }
}

// ============================================================
// Codex auth + proxy (minimal version)
//
// FEATURE FLAG: the whole block below is guarded by __CW_CODEX_OAUTH__
// (build-time define, see wxt.config.ts). In the Chrome Web Store build
// (CW_CODEX_OAUTH=0) every OpenAI endpoint / client_id / UA string is
// treeshaken out of the bundle — no OpenAI code ships at all.
// ============================================================

declare const __CW_CODEX_OAUTH__: boolean;
const CODEX_OAUTH_ENABLED: boolean = __CW_CODEX_OAUTH__;

// Module-level holder for the Codex block's exports. The block below keeps
// its original `if (CODEX_OAUTH_ENABLED) {}` scoping (store build: block is
// folded away, CODEX stays null, no OpenAI strings ship). Dev build (no
// minify): the block RUNS and populates CODEX, so call sites inside
// defineBackground can access the helpers via CODEX.xxx — fixing the
// ReferenceError where bare names leaked across the block boundary.
interface CodexTokensLike { access_token?: string | null; refresh_token?: string; [k: string]: unknown }
interface CodexBlockExports {
  getCodexTokens(): Promise<CodexTokensLike | null>;
  decodeJwtPayload(token: string): Record<string, any> | null;
  refreshCodexAccessToken(tokens: CodexTokensLike): Promise<CodexTokensLike>;
  saveCodexTokens(tokens: unknown): Promise<void>;
  getPendingCodexAuth(): Promise<Record<string, any> | null>;
  savePendingCodexAuth(data: unknown): Promise<void>;
  clearPendingCodexAuth(): Promise<void>;
  pollCodexAuthOnce(deviceAuthId: string, userCode: string): Promise<Record<string, any>>;
  parseJsonSafe(resp: Response): Promise<{ text: string; json: any }>;
  codexHeaders(accessToken: string, extraHeaders?: Record<string, string>): Record<string, string>;
  getCodexResetCredits(tokens: CodexTokensLike): Promise<unknown>;
  getCodexUsageLive(tokens: CodexTokensLike): Promise<unknown>;
  persistCodexUsageLive(live: any): Promise<void>;
  consumeCodexResetCredit(tokens: CodexTokensLike, creditId: string): Promise<unknown>;
  DEVICEAUTH_USERCODE_URL: string;
  DEVICE_VERIFY_URL: string;
  CODEX_CLIENT_ID: string;
  CODEX_AUTH_POLL_ALARM: string;
  CODEX_RESPONSES_URL: string;
  CODEX_BACKEND_API_URL: string;
  TOKEN_REFRESH_MARGIN_MS: number;
  parseCodexModels: (value: unknown) => Array<{ id: string; name: string; contextWindow: number; capabilities: string[] }>;
}
let CODEX = null as null | CodexBlockExports;
const CODEX_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
let codexModelsRequestSequence = 0;
let codexModelsCache: {
  accessToken: string;
  models: ReturnType<CodexBlockExports['parseCodexModels']>;
  probe: Record<string, unknown>;
  expiresAt: number;
} | null = null;

// The entire Codex block below is wrapped in `if (CODEX_OAUTH_ENABLED) {}`.
// This is what makes the store build (CW_CODEX_OAUTH=0) actually DROP the
// code: esbuild folds `if (false) { ... }` at block level and eliminates the
// whole scope — every OpenAI URL / client_id / UA string vanishes from the
// bundle. (A bare top-level `const FLAG && ...` guard is NOT enough: the
// helper functions and their string constants stay module-scope and survive
// tree-shaking — verified by grepping the first store build.)
// All call sites outside this block already check CODEX_OAUTH_ENABLED before
// referencing these helpers, so the internal block scoping is safe.
if (CODEX_OAUTH_ENABLED) {

const DEVICEAUTH_USERCODE_URL = 'https://auth.openai.com/api/accounts/deviceauth/usercode';
const DEVICEAUTH_TOKEN_URL = 'https://auth.openai.com/api/accounts/deviceauth/token';
const OAUTH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
const DEVICE_VERIFY_URL = 'https://auth.openai.com/codex/device';
const CODEX_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses';
const CODEX_BACKEND_API_URL = 'https://chatgpt.com/backend-api';
const CODEX_RESET_CREDITS_URL = `${CODEX_BACKEND_API_URL}/wham/rate-limit-reset-credits`;
// Discovered 2026-09-17: live usage query endpoint. Returns the same 5h/weekly
// windows as the responses headers plus credits, spend control and available
// models — without consuming quota or requiring a prior real request.
const CODEX_USAGE_URL = `${CODEX_BACKEND_API_URL}/codex/usage`;
const CODEX_RESET_CONSUME_URL = `${CODEX_RESET_CREDITS_URL}/consume`;
const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const CODEX_REDIRECT_URI = 'https://auth.openai.com/deviceauth/callback';
const CODEX_PENDING_AUTH_KEY = 'codex_pending_auth';
const CODEX_AUTH_POLL_ALARM = 'codex_auth_poll_alarm';
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000; // refresh 5 min before expiry

function parseCodexModels(value: unknown) {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { models?: unknown }).models)) return [];
  const models = (value as { models: unknown[] }).models;
  return models.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const model = item as Record<string, unknown>;
    if (typeof model.slug !== 'string' || !model.slug.trim()) return [];
    const name = typeof model.display_name === 'string' && model.display_name.trim() ? model.display_name : model.slug;
    const capabilities = ['code', 'reasoning'];
    if (Array.isArray(model.input_modalities) && model.input_modalities.includes('image')) capabilities.push('vision');
    return [{ id: model.slug, name, contextWindow: typeof model.context_window === 'number' && Number.isFinite(model.context_window) && model.context_window > 0 ? model.context_window : 200000, capabilities }];
  });
}


async function saveCodexTokens(tokens: any) {
  await chrome.storage.local.set({ codex_tokens: tokens, codex_token_saved_at: Date.now() });
}

async function getCodexTokens() {
  const { codex_tokens } = await chrome.storage.local.get('codex_tokens');
  return codex_tokens || null;
}

async function savePendingCodexAuth(data: any) {
  await chrome.storage.local.set({ [CODEX_PENDING_AUTH_KEY]: data });
}

async function getPendingCodexAuth() {
  const got = await chrome.storage.local.get(CODEX_PENDING_AUTH_KEY);
  return got?.[CODEX_PENDING_AUTH_KEY] || null;
}

async function clearPendingCodexAuth() {
  await chrome.storage.local.remove(CODEX_PENDING_AUTH_KEY);
  await chrome.alarms.clear(CODEX_AUTH_POLL_ALARM);
}

function decodeJwtPayload(token: string): any {
  try {
    const [, payload] = String(token || '').split('.');
    if (!payload) return null;
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '='));
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function codexHeaders(accessToken: string, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    authorization: `Bearer ${accessToken}`,
    'User-Agent': 'codex_cli_rs/0.0.0 (CreatorWeave Extension)',
    originator: 'codex_cli_rs',
    ...extraHeaders,
  };

  const payload = decodeJwtPayload(accessToken);
  const accountId = payload?.['https://api.openai.com/auth']?.chatgpt_account_id;
  if (accountId) headers['ChatGPT-Account-ID'] = accountId;

  return headers;
}

async function parseJsonSafe(resp: Response) {
  const text = await resp.text();
  try {
    return { text, json: text ? JSON.parse(text) : null };
  } catch {
    return { text, json: null };
  }
}

async function refreshCodexAccessToken(tokens: any) {
  if (!tokens?.refresh_token) {
    throw new Error('Missing refresh_token');
  }

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: String(tokens.refresh_token),
    client_id: CODEX_CLIENT_ID,
  });

  const resp = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });

  const parsed = await parseJsonSafe(resp);
  if (!resp.ok || !parsed?.json?.access_token) {
    throw new Error(`Refresh failed (${resp.status}): ${JSON.stringify(parsed.json || parsed.text)}`);
  }

  const merged = {
    ...tokens,
    ...parsed.json,
    refresh_token: parsed.json.refresh_token || tokens.refresh_token,
  };
  await saveCodexTokens(merged);
  return merged;
}

type CodexResetCreditsResponse = {
  credits?: Array<{
    id?: string;
    status?: string;
    reset_type?: string;
    granted_at?: string;
    expires_at?: string;
    title?: string;
  }>;
  available_count?: number;
};

async function codexBackendJsonRequest<T>(
  url: string,
  tokens: any,
  init: RequestInit = {},
): Promise<T> {
  const request = (accessToken: string) => fetch(url, {
    ...init,
    headers: {
      ...codexHeaders(accessToken, {
        accept: 'application/json',
        ...(init.headers as Record<string, string> || {}),
      }),
    },
  });

  let response = await request(tokens.access_token);
  if (response.status === 401 && tokens.refresh_token) {
    tokens = await refreshCodexAccessToken(tokens);
    response = await request(tokens.access_token);
  }

  const { text, json } = await parseJsonSafe(response);
  if (!response.ok) {
    throw new Error(`Codex request failed (${response.status}): ${JSON.stringify(json || text)}`);
  }
  return (json ?? {}) as T;
}

async function getCodexResetCredits(tokens: any): Promise<CodexResetCreditsResponse> {
  const data = await codexBackendJsonRequest<CodexResetCreditsResponse>(CODEX_RESET_CREDITS_URL, tokens);
  // Cache for the popup's stale-while-revalidate render (same pattern as
  // codex_usage): the next popup open paints this instantly instead of
  // staring at an empty box during the network round-trip.
  await chrome.storage.local.set({ codex_reset_credits: { data, updatedAt: Date.now() } });
  return data;
}

// Codex usage snapshot from the live /codex/usage endpoint. The five-hour and
// weekly windows overlap with the responses headers, but this adds credits,
// spend control and per-model availability, and it works without a prior real
// request (the header path only updates after an actual Codex turn).
type CodexUsageWindow = {
  used_percent?: number;
  limit_window_seconds?: number;
  reset_after_seconds?: number;
  reset_at?: number;
};

type CodexUsageLive = {
  plan_type?: string;
  rate_limit?: {
    allowed?: boolean;
    limit_reached?: boolean;
    primary_window?: CodexUsageWindow;
    secondary_window?: CodexUsageWindow;
  };
  credits?: {
    has_credits?: boolean;
    unlimited?: boolean;
    overage_limit_reached?: boolean;
    balance?: string | number | null;
  };
  spend_control?: {
    reached?: boolean;
    individual_limit?: {
      source?: string;
      unit?: string;
      limit?: string;
      used?: string;
      remaining?: string;
      used_percent?: number;
      remaining_percent?: number;
      reset_at?: number;
    } | null;
  } | null;
  model_usage?: Record<string, { available?: boolean; available_at?: string | null; credits_would_enable?: boolean }> | null;
  rate_limit_reset_credits?: { available_count?: number; applicable_available_count?: number } | null;
};

async function getCodexUsageLive(tokens: any): Promise<CodexUsageLive> {
  return codexBackendJsonRequest<CodexUsageLive>(CODEX_USAGE_URL, tokens);
}

// Persist a live usage snapshot in the same `codex_usage` shape the popup
// already reads, plus the untouched live payload for richer rendering.
async function persistCodexUsageLive(live: CodexUsageLive) {
  const rateLimit = live?.rate_limit || {};
  const headers: Record<string, string> = {};
  const toHeader = (prefix: string, win: CodexUsageWindow | undefined) => {
    if (!win || typeof win.used_percent !== 'number') return;
    headers[prefix + '-used-percent'] = String(win.used_percent);
    if (typeof win.limit_window_seconds === 'number') {
      headers[prefix + '-window-minutes'] = String(Math.round(win.limit_window_seconds / 60));
    }
    if (typeof win.reset_at === 'number') headers[prefix + '-reset-at'] = String(win.reset_at);
  };
  toHeader('x-codex-primary', rateLimit.primary_window);
  toHeader('x-codex-secondary', rateLimit.secondary_window);
  if (live?.plan_type) headers['x-codex-plan-type'] = live.plan_type;
  await chrome.storage.local.set({ codex_usage: { headers, live, updatedAt: Date.now() } });
}

async function consumeCodexResetCredit(tokens: any, creditId: string) {
  const redeemRequestId = typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return codexBackendJsonRequest<{ code?: string; windows_reset?: number; credit?: unknown }>(
    CODEX_RESET_CONSUME_URL,
    tokens,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credit_id: creditId, redeem_request_id: redeemRequestId }),
    },
  );
}

async function pollCodexAuthOnce(deviceAuthId: string, userCode: string) {
  const resp = await fetch(DEVICEAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: CODEX_CLIENT_ID,
      device_auth_id: deviceAuthId,
      user_code: userCode,
    }),
  });
  const { text, json } = await parseJsonSafe(resp);

  if (!resp.ok) {
    const code = json?.error || json?.error_code || 'unknown';
    if (code === 'authorization_pending' || code === 'slow_down') {
      return { ok: true, done: false, pending: true, code };
    }
    return { ok: false, status: resp.status, error: json || text };
  }

  if (!json?.authorization_code || !json?.code_verifier) {
    return { ok: false, error: 'Missing authorization_code/code_verifier in deviceauth response' };
  }

  const oauthBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: json.authorization_code,
    code_verifier: json.code_verifier,
    client_id: CODEX_CLIENT_ID,
    redirect_uri: CODEX_REDIRECT_URI,
  });

  const oauthResp = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: oauthBody,
  });
  const oauthParsed = await parseJsonSafe(oauthResp);
  if (!oauthResp.ok) {
    return { ok: false, status: oauthResp.status, error: oauthParsed.json || oauthParsed.text };
  }

  await saveCodexTokens(oauthParsed.json);
  await clearPendingCodexAuth();
  return { ok: true, done: true };
}

// Populate the module-level holder so defineBackground call sites can reach
// these block-scoped helpers. Runs only when CODEX_OAUTH_ENABLED (dev/prod
// internal builds); the store build folds the whole block away.
CODEX = {
  getCodexTokens,
  decodeJwtPayload,
  refreshCodexAccessToken,
  saveCodexTokens,
  getPendingCodexAuth,
  savePendingCodexAuth,
  clearPendingCodexAuth,
  pollCodexAuthOnce,
  parseJsonSafe,
  codexHeaders,
  getCodexResetCredits,
  getCodexUsageLive,
  persistCodexUsageLive,
  consumeCodexResetCredit,
  DEVICEAUTH_USERCODE_URL,
  DEVICE_VERIFY_URL,
  CODEX_CLIENT_ID,
  CODEX_AUTH_POLL_ALARM,
  CODEX_RESPONSES_URL,
  TOKEN_REFRESH_MARGIN_MS,
  parseCodexModels,
  CODEX_BACKEND_API_URL,
};

}

// ============================================================
// Message listener
// ============================================================

export default defineBackground(() => {
  installBrowserLifecycle()
  installCdpIdleWatch()
  let tabWebMCP: ReturnType<typeof createTabWebMCPApi> | undefined
  const adapterService = installAdapterBackground({
    runBrowser: (owner, request, signal) => {
      if (!tabWebMCP) throw new Error('WebMCP browser API is unavailable')
      return runBrowserRequest(owner, request, signal, tabWebMCP)
    },
  })
  installAdapterCatalog(tabId => adapterService.listForTab(tabId), () => adapterService.snapshot())
  tabWebMCP = createTabWebMCPApi(adapterService)
  installAdapterInvoker((tabId, name, args, signal) => adapterService.invokeForTab(tabId, name, args, signal))
  const browserTasks = new Map<string, AbortController>()
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!['browser_command', 'browser_command_ping', 'browser_command_cancel'].includes(message?.type)) return false
    if (!isTrustedCreatorWeaveSenderUrl(sender.url) || sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: 'Browser commands require a trusted CreatorWeave page' })
      return false
    }
    if (message.type === 'browser_command_ping') { sendResponse({ ok: true }); return false }
    const owner = `${sender.tab?.id ?? 'panel'}:${sender.documentId ?? sender.url}:${sender.frameId ?? 0}`
    if (typeof message.requestId !== 'string' || message.requestId.length > 100) {
      sendResponse({ ok: false, error: { message: 'Missing browser request ID' } }); return false
    }
    const key = `${owner}:${message.requestId}`
    if (message.type === 'browser_command_cancel') {
      browserTasks.get(key)?.abort(new Error('Browser command canceled'))
      sendResponse({ ok: true }); return false
    }
    if (browserTasks.has(key)) { sendResponse({ ok: false, error: { message: 'Duplicate browser request ID' } }); return false }
    const controller = new AbortController()
    browserTasks.set(key, controller)
    // Revalidate at the privileged boundary; page messages are untrusted.
    Promise.resolve().then(async () => {
      const raw = message.request
      if (!raw || typeof raw.command !== 'string' || !Array.isArray(raw.positionals) || !raw.options || typeof raw.options !== 'object') throw new Error('Invalid browser command request')
      const args = [raw.command, ...Object.entries(raw.options).map(([key, value]) => value === true ? `--${key}` : `--${key}=${value}`), '--', ...raw.positionals]
      const request = parseBrowserCommand({ args, stdin: raw.stdin })
      return runBrowserRequest(owner, request, controller.signal, tabWebMCP)
    }).then(result => sendResponse({ ok: true, result }), error => sendResponse({ ok: false, error: serializeBrowserError(error) })).finally(() => browserTasks.delete(key))
    return true
  })
  if (!CODEX_OAUTH_ENABLED) {
    // Store build: Codex OAuth stripped. Alarm listener below still registers
    // the non-Codex branches (schedule triggers), so keep going — only the
    // Codex-specific proactive refresh and auth-poll branches are skipped.
  }
  // ── Proactive token refresh: check on startup and every 5 minutes ──
  const CODEX_TOKEN_REFRESH_ALARM = 'codex_token_refresh_alarm';

  async function proactiveRefreshIfNeeded() {
    try {
      const tokens = await CODEX!.getCodexTokens();
      if (!tokens?.access_token) return;

      const payload = CODEX!.decodeJwtPayload(tokens.access_token);
      if (!payload?.exp) return; // can't determine expiry, skip

      const expiresAt = payload.exp * 1000; // JWT exp is in seconds
      const now = Date.now();

      if (now >= expiresAt - CODEX!.TOKEN_REFRESH_MARGIN_MS) {
        // Token is expired or about to expire — try refresh
        if (tokens.refresh_token) {
          try {
            await CODEX!.refreshCodexAccessToken(tokens);
          } catch (err) {
            console.warn('[Codex] Proactive refresh failed:', err instanceof Error ? err.message : err);
            // Clear tokens if refresh fails and token is already expired
            if (now >= expiresAt) {
              await CODEX!.saveCodexTokens({ ...tokens, access_token: null });
            }
          }
        }
      }
    } catch {
      // Silently ignore
    }
  }

  // ── Live usage refresh (GET /backend-api/codex/usage) ──
  // A read-only quota query: costs no tokens and does not consume rate-limit
  // windows. Throttled to once per 4 minutes so the shared 5-minute token
  // alarm can piggyback on it without hammering the backend. On failure the
  // previously persisted snapshot stays untouched, so the popup keeps showing
  // stale-but-valid data.
  const CODEX_USAGE_REFRESH_MIN_INTERVAL_MS = 4 * 60 * 1000;
  let codexUsageLastRefreshAt = 0;

  async function refreshCodexUsageThrottled() {
    if (Date.now() - codexUsageLastRefreshAt < CODEX_USAGE_REFRESH_MIN_INTERVAL_MS) return;
    codexUsageLastRefreshAt = Date.now();
    try {
      const tokens = await CODEX!.getCodexTokens();
      if (!tokens?.access_token) return;
      const live = await CODEX!.getCodexUsageLive(tokens);
      await CODEX!.persistCodexUsageLive(live);
    } catch (err) {
      console.warn('[Codex] Usage refresh failed:', err instanceof Error ? err.message : err);
    }
  }

  // Check on service worker startup
  if (CODEX_OAUTH_ENABLED) proactiveRefreshIfNeeded();

  // Schedule periodic checks (every 5 minutes)
  if (CODEX_OAUTH_ENABLED) chrome.alarms.create(CODEX_TOKEN_REFRESH_ALARM, { periodInMinutes: 5 });

  chrome.alarms.onAlarm.addListener(async (alarm) => {
    // Side-panel package opt-in recovery reload (findings: "Recovery reload
    // is lost" / "Enabled state persists without reload"): durable reload
    // retries for an enabled-but-unloaded package. Returns true when the
    // alarm belonged to this feature.
    if (await handlePackageOptInRecoveryAlarm(alarm)) return;

    if (CODEX_OAUTH_ENABLED && alarm.name === CODEX_TOKEN_REFRESH_ALARM) {
      await proactiveRefreshIfNeeded();
      await refreshCodexUsageThrottled();
      return;
    }

    // Schedule alarm — forward trigger to the active CreatorWeave tab
    if (alarm.name.startsWith('sched_')) {
      const scheduleId = alarm.name.slice(6) // strip 'sched_' prefix
      await forwardScheduleTrigger(scheduleId)
      return
    }

    if (!CODEX_OAUTH_ENABLED || alarm.name !== CODEX!.CODEX_AUTH_POLL_ALARM) return;
    try {
      const pending = await CODEX!.getPendingCodexAuth();
      if (!pending) {
        await chrome.alarms.clear(CODEX!.CODEX_AUTH_POLL_ALARM);
        return;
      }
      if (!pending.expires_at || pending.expires_at <= Date.now()) {
        await CODEX!.clearPendingCodexAuth();
        return;
      }
      await CODEX!.pollCodexAuthOnce(pending.device_auth_id, pending.user_code);
    } catch {
      // keep alarm for next retry
    }
  });

  // ── Schedule Alarm Handler ──────────────────────────────────────────────
  // When a schedule alarm fires, we forward the trigger to the active CreatorWeave tab.
  // The extension cannot access OPFS directly, so it delegates to the page.

  // Track the active CreatorWeave tab ID (updated on tab activation)
  let _creatorWeaveTabId: number | null = null

  // Per-tab side panel state is tracked via chrome.sidePanel.getOptions()
  // (the single source of truth) instead of a local Set — see toggle handler
  // below for the rationale (no onClosed event exists for chrome.sidePanel).

  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    try {
      const tab = await chrome.tabs.get(activeInfo.tabId)
      if (tab?.id && tab.url && !tab.url.startsWith('chrome://') && !tab.url.startsWith('chrome-extension://')) {
        _creatorWeaveTabId = tab.id
      }
    } catch {
      // ignore
    }
  })

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && tab.url && !tab.url.startsWith('chrome://')) {
      _creatorWeaveTabId = tabId
    }
  })

  // Global-mode open state (one panel per window). Backed by
  // chrome.storage.session so it SURVIVES MV3 service-worker restarts — a
  // plain in-memory flag forgot the state when Edge recycled the SW, the
  // toggle then misfired "open" on an already-open panel and the resulting
  // setOptions path swap reloaded the panel's web app (state wipe). The
  // in-memory cache is the fast sync read; session storage is the truth.
  const GLOBAL_PANEL_OPEN_KEY = 'cw_global_panel_open'
  const _globalPanelOpenState = { open: false, hydrated: false }

  /** Resolves once the startup hydration read completes (success or not). */
  let _resolveHydration: (() => void) | undefined
  const _hydration = new Promise<void>((resolve) => { _resolveHydration = resolve })

  function setGlobalPanelOpen(open: boolean): void {
    _globalPanelOpenState.open = open
    if (!open) clearPanelSettleState()
    void chrome.storage.session.set({ [GLOBAL_PANEL_OPEN_KEY]: open }).catch(() => {})
  }

  // ── Settle protocol ─────────────────────────────────────────────
  // Edge (#222) reloads the side-panel document whenever its live URL
  // differs from the URL registered via setOptions. The web app MUST end up
  // on /projects/:projectId, so we let IT decide the final URL and re-register
  // it once — after which the live URL stays byte-identical for the panel's
  // lifetime and tab switches no longer trigger reloads.
  // The launch metadata (binding + hostname) lives in storage.session so the
  // web app can recover it after any reload that strips the query params.
  const PANEL_SETTLE_STATE_KEY = 'cw_panel_settle_state_v1'

  interface PanelSettleState {
    bindingId: string
    hostname: string | null
    settledPath: string | null
    /**
     * A floating-button click that OPENED this panel session and has not been
     * pulled by the web app yet.
     *
     * The click is recorded here rather than pushed to the panel because the
     * panel does not exist yet at click time — the click is what opens it. The
     * web app pulls this on boot and reports `eo2weave_floating_btn`, so the
     * report still runs through the web app's analytics module instead of
     * forking the event dictionary into the extension.
     *
     * Only set when the click actually opened the panel. A click that CLOSES
     * an already-open panel is not recorded: the panel document is torn down
     * before it could report, and counting a close as a launch would make the
     * metric mean "clicks" while the dimension reads like "sessions".
     */
    floatingClick?: { hostname: string | null; at: number }
  }

  let _panelSettleState: PanelSettleState | null = null

  function persistPanelSettleState(): void {
    void chrome.storage.session
      .set({ [PANEL_SETTLE_STATE_KEY]: _panelSettleState })
      .catch(() => {})
  }

  /** Drop the panel session's settle state (panel closed). Declared after the
   * state variable so callers above (setGlobalPanelOpen) can safely reference
   * it — function declarations hoist, the `let` binding is only touched at
   * call time. */
  function clearPanelSettleState(): void {
    _panelSettleState = null
    persistPanelSettleState()
  }

  void (async () => {
    try {
      const stored = await chrome.storage.session.get(PANEL_SETTLE_STATE_KEY)
      const raw = stored[PANEL_SETTLE_STATE_KEY]
      if (raw && typeof raw === 'object' && typeof (raw as PanelSettleState).bindingId === 'string') {
        _panelSettleState = raw as PanelSettleState
      }
    } catch {}
  })()

  void (async () => {
    try {
      const stored = await chrome.storage.session.get(GLOBAL_PANEL_OPEN_KEY)
      _globalPanelOpenState.open = stored[GLOBAL_PANEL_OPEN_KEY] === true
    } catch {}
    _globalPanelOpenState.hydrated = true
    _resolveHydration!()

    // sidePanel.onOpened/onClosed (newer Chromium) keep the flag accurate
    // when the user closes/opens the panel OUTSIDE our toggle (the X button
    // used to desync us — there was no way to observe it before).
    // Feature-detect: older browsers lack the events entirely.
    if (
      typeof (chrome.sidePanel as any).onOpened?.addListener !== 'function' ||
      typeof (chrome.sidePanel as any).onClosed?.addListener !== 'function'
    ) return
    ;(chrome.sidePanel as any).onOpened.addListener(() => {
      setGlobalPanelOpen(true)
    })
    ;(chrome.sidePanel as any).onClosed.addListener(() => {
      setGlobalPanelOpen(false)
    })
  })()

  chrome.tabs.onRemoved.addListener((tabId) => {
    // Tab closed → its WebMCP registry entry is stale; drop it so the
    // popup/discover snapshot never lists tools from dead tabs.
    unregisterTab(tabId).catch(() => {})
    forgetTabNavigationEpoch(tabId)
  })

  // Feed the per-tab navigation epochs used by the page-action CSP
  // fallback's replacement-document guard (see tabNavigationEpoch above).
  installTabNavigationEpochListener()

  /**
   * Forward a schedule trigger to the CreatorWeave page.
   * Returns true if forwarded successfully, false if no active tab.
   */
  async function forwardScheduleTrigger(scheduleId: string): Promise<boolean> {
    if (!_creatorWeaveTabId) {
      // Try to find a CreatorWeave tab
      try {
        const tabs = await chrome.tabs.query({ url: ['*://*/*'] })
        const cwTab = tabs.find(t => t.id && t.url && !t.url.startsWith('chrome://') && !t.url.startsWith('chrome-extension://'))
        if (cwTab?.id) {
          _creatorWeaveTabId = cwTab.id
        } else {
          return false
        }
      } catch {
        return false
      }
    }

    try {
      await chrome.tabs.sendMessage(_creatorWeaveTabId, {
        type: 'cw_schedule_run',
        scheduleId,
      })
      return true
    } catch {
      // Tab may be closed or not responding
      _creatorWeaveTabId = null
      return false
    }
  }

  /**
   * Show a desktop notification for schedule events.
   */
  async function showScheduleNotification(options: {
    title: string
    body: string
    scheduleId?: string
  }): Promise<void> {
    try {
      await chrome.notifications.create({
        type: 'basic',
        iconUrl: '/icon.png',
        title: options.title,
        message: options.body,
        priority: 1,
      })
    } catch {
      // notifications may not be available
    }
  }

  // ── Agent completion notifications ────────────────────────────────────────
  // The Web SW's showNotification cannot focus a tab (Web SWs lack tab
  // privileges), so agent-loop-complete notifications route through the
  // extension background instead: chrome.notifications + onClicked →
  // chrome.tabs.update(tabId, { active: true }) refocuses the CreatorWeave tab.

  /** sender tab ids of pending agent notifications, keyed by notification id */
  const _agentNotifTabs = new Map<string, number>()

  /** Show an agent-completion notification that focuses the sender tab on click. */
  async function showAgentNotification(options: {
    title: string
    body: string
    conversationId?: string
    tabId?: number
  }): Promise<void> {
    try {
      const notifId = `agent-${Date.now()}`
      if (typeof options.tabId === 'number') {
        _agentNotifTabs.set(notifId, options.tabId)
      }
      await chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl: '/icon.png',
        title: options.title,
        message: options.body,
        priority: 1,
        requireInteraction: false,
      })
    } catch {
      // notifications may not be available
    }
  }

  // ── WebMCP native bridge (Codex / external agents) ──────────────────────
  // Long-lived connectNative port keeping the cw-native-host daemon alive.
  // Relay requests are answered via invokeWebMCPTool + registry (per-host
  // authorization enforced there, same as in-app invocations).
  const webmcpNativeBridge = getWebMCPNativeBridge({
    invokeTool: async (request) => {
      return invokeWebMCPTool({
        targetTabId: request.tabId,
        origin: request.origin,
        toolName: request.toolName,
        args: request.args,
      })
    },
    listTools: async (): Promise<WebMCPDiscoveredTool[]> => {
      // Bridge has no window context — list tools from ALL windows.
      // Fallback scan: tabs opened BEFORE the extension (re)loaded have no
      // content script and never report to the registry (registry-silent).
      // The popup's discover path probes them; the bridge must too, or a
      // freshly-enabled bridge shows an empty tool list until every page is
      // manually refreshed. discoverWebMCPToolsInCurrentWindow(undefined)
      // merges registry data + probes silent tabs across ALL windows.
      const discovery = await discoverWebMCPToolsInCurrentWindow(undefined)
      const tools: WebMCPDiscoveredTool[] = discovery.ok ? discovery.tools : entriesToDiscoveredTools(await getRegistryEntries())
      // Authorization filter: disabled hosts must not exist for
      // external agents either (mirrors webmcp_discover_tools policy).
      const hostMap = await getHostAuthorizationMap()
      const annotated = annotateToolsWithHostAuthorization(tools, hostMap)
      return annotated.filter(
        (tool: WebMCPDiscoveredTool & { hostEnabled?: boolean }) =>
          tool.hostEnabled !== false,
      )
    },
  })
  // MV3 SW restart: re-launch the daemon if the user had it enabled.
  void webmcpNativeBridge.resumeIfEnabled()

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    // Only claim OUR message types — an unconditional `return true` would
    // keep the sendResponse channel open for unrelated messages and race
    // the main listener above.
    if (message?.type !== 'webmcp_bridge_get_status' && message?.type !== 'webmcp_bridge_set_enabled') {
      return false
    }
    (async () => {
      if (message?.type === 'webmcp_bridge_get_status') {
        const enabled = await webmcpNativeBridge.isEnabled()
        sendResponse({ ok: true, enabled, status: webmcpNativeBridge.getStatus() })
        return
      }
      if (message?.type === 'webmcp_bridge_set_enabled') {
        try {
          await webmcpNativeBridge.setEnabled(message.enabled === true)
          const enabled = await webmcpNativeBridge.isEnabled()
          sendResponse({ ok: true, enabled, status: webmcpNativeBridge.getStatus() })
        } catch (err: any) {
          sendResponse({ ok: false, error: String(err?.message || err) })
        }
        return
      }
    })().catch(() => {
      sendResponse({ ok: false, error: 'webmcp bridge handler failed' })
    })
    return true // async sendResponse
  })

  chrome.notifications.onClicked.addListener((notifId) => {
    const tabId = _agentNotifTabs.get(notifId)
    if (tabId === undefined) return // not an agent notification
    _agentNotifTabs.delete(notifId)
    chrome.tabs.update(tabId, { active: true }).catch(() => {
      // Tab may be closed — ignore
    })
    // Also raise the tab's window (tab activation alone may not unminimize).
    chrome.tabs.get(tabId).then((tab) => {
      if (tab.windowId) chrome.windows.update(tab.windowId, { focused: true }).catch(() => {})
    }).catch(() => {})
  })

  chrome.notifications.onClosed.addListener((notifId) => {
    _agentNotifTabs.delete(notifId)
  })

  // ── Side panel open (shared: floating page button toggle + popup CTA) ──
  // Synchronous on purpose: chrome.sidePanel.open() must be called within
  // the user-gesture call stack of the triggering onMessage handler.
  function openSidePanelForTab(
    tabId: number,
    pageUrl: string,
    windowId?: number,
    respond?: (ok: boolean) => void,
    floatingClick?: { hostname: string | null },
  ): void {
    const bindingId = crypto.randomUUID()
    rememberSidePanelBinding(bindingId, tabId)

    const params = new URLSearchParams()
    params.set('source', 'side_panel')
    params.set('binding', bindingId)
    if (pageUrl) {
      try {
        params.set('origin', new URL(pageUrl).origin)
      } catch {}
    }

    // Site (.cn/.com) is chosen at runtime by browser language; dev builds
    // target the local Vite server (handled inside getCwWebappBaseUrl).
    const cwBase = getCwWebappBaseUrl()
    // Next.js App Router owns pathname routing. Put launch metadata in the
    // real query string rather than the fragment: `/#/?…` is not a route in
    // Next, and its root-page redirect can win the startup race before the
    // side-panel routing handler consumes the metadata.
    const cwUrl = `${cwBase}${CW_WEBAPP_APP_PATH}?${params.toString()}`
    // eslint-disable-next-line no-console
    console.log('[CreatorWeave][bg] opening side panel', {
      tabId,
      windowId,
      pageUrl,
      cwUrl,
    })

    // New panel session: reset the settle state so the web app's pending
    // hostname routes to its project once storage boots.
    _panelSettleState = {
      bindingId,
      hostname: (() => {
        try { return new URL(pageUrl).hostname } catch { return null }
      })(),
      settledPath: null,
      // Only the floating-button path passes this. The field is what the web
      // app pulls on boot to report `eo2weave_floating_btn`.
      ...(floatingClick ? { floatingClick: { ...floatingClick, at: Date.now() } } : {}),
    }
    persistPanelSettleState()

    // Window-scoped global panel: enable window-wide, then open. Per-tab
    // panels are force-closed on tab switch in Edge and give inconsistent
    // UX in Chrome (the panel dismisses on switch and "follow the active
    // tab" reading is unusable).
    // setOptions must run BEFORE open; do NOT await (preserves user gesture).
    // Pattern from Chrome's official sample + the user-gesture thread:
    // https://groups.google.com/a/chromium.org/g/chromium-extensions/c/S2bR12jOCKA
    chrome.sidePanel.setOptions({
      path: cwUrl,
      enabled: true,
    })
    // OpenOptions requires tabId or windowId (typed union). Tab-originated
    // clicks always carry windowId; the { tabId } fallback is purely
    // defensive and should not happen in practice.
    const openArgs: chrome.sidePanel.OpenOptions =
      typeof windowId === 'number' ? { windowId } : { tabId }
    chrome.sidePanel.open(openArgs).then(() => {
      setGlobalPanelOpen(true)
      respond?.(true)
    }).catch((err: any) => {
      console.warn('[CreatorWeave] Side panel open failed:', err)
      // Same #487 contract as the cw_side_panel_open branch below: report the
      // failure so a launching content script can fall back to the link.
      respond?.(false)
    })
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'webmcp_provider_call' || message?.type === 'webmcp_package_lock' || message?.type === 'webmcp_packages_changed_notify' || (typeof message?.type === 'string' && (message.type.startsWith('webmcp_adapter_') || message.type.startsWith('webmcp_packages_') || message.type.startsWith('webmcp_registry_')))) return false
    // The dedicated bridge listener (registered above) owns these types —
    // answering here would race it and close the channel early.
    if (['browser_command', 'browser_command_ping', 'browser_command_cancel'].includes(message?.type)) return false
    if (message?.type === 'webmcp_bridge_get_status' || message?.type === 'webmcp_bridge_set_enabled') {
      return false
    }

    // ── Side Panel: toggle open/close on user click ──
    // Per Chrome's official sample, chrome.sidePanel.open() can be called
    // from background's onMessage when triggered by a content script click.
    // Must use tabId (not windowId) for the gesture to work.
    //
    // Triggered by side-panel-button.content.ts (which runs on <all_urls>)
    // when the user clicks the floating "launch 怡氧®AI" button on any page.
    // Toggles: if the side panel is currently open for this tab, close it
    // (via setOptions { enabled: false }); otherwise open it.
    //
    // URL params carry only the initial routing metadata. The web app stores
    // that transient state in sessionStorage and removes it from the URL.
    // The extension owns target selection through an opaque binding. The web
    // app stores that binding in sessionStorage after cleaning the URL.
    // Page context (URL/title/selected text/business fields) is fetched
    // live per LLM call via the pull-based bridge — see
    // `requestBoundPageContext` handler below.
    // ── Side panel: state probe for the popup ──
    // The popup must NOT blindly rebind when the global (Edge) panel is
    // already open: a new binding + setOptions path swap would navigate the
    // panel's web app and wipe its conversation state. It asks us first; we
    // answer from hydrated state only (no side effects).
    //
    // Hydration gate: the popup's query itself WAKES a recycled SW, and an
    // immediate synchronous reply would read the un-hydrated default
    // ("closed") even though the panel is open — the popup would then cache
    // that lie, its user would click, and the toggle-open path would rebind
    // + navigate the panel (the exact reload bug we're fixing). We hold the
    // response until hydration completes; the hop is ~ms, far inside the
    // popup click's transient-activation window.
    // ── Edge settle protocol ──
    // The side-panel web app resolved its final URL (per-hostname project
    // route) and asks us to re-register it via setOptions. From now on the
    // live URL matches the registered path byte-for-byte, so Edge no longer
    // reloads the panel on tab switches (Extensions#222).
    //
    // SECURITY: sender.tab is undefined for extension-page documents
    // (side panel / popup) and defined for content-script relays (any web
    // page). A web page must NOT be able to rewrite our panel registration.
    if (message.type === 'cw_side_panel_settle') {
      // SECURITY: sender.tab is undefined for extension-page documents
      // (side panel / popup) and defined for content-script relays (any web
      // page). A web page must NOT be able to rewrite our panel registration.
      if (_sender.tab !== undefined) {
        sendResponse({ ok: false, error: 'settle is only available to the side-panel document' })
        return false
      }
      const path = typeof message.path === 'string' ? message.path : ''
      if (!path.startsWith('/') || path.includes('://') || path.startsWith('//')) {
        sendResponse({ ok: false, error: 'invalid settle path' })
        return false
      }
      const state = _panelSettleState
      if (!state || typeof state.bindingId !== 'string') {
        sendResponse({ ok: false, error: 'no active side-panel session' })
        return false
      }
      state.settledPath = path
      persistPanelSettleState()
      // `path` arrives as the web app's pathname+search (e.g.
      // /projects/proj_x). setOptions resolves bare paths against the
      // EXTENSION origin (→ chrome-extension://<id>/projects/... →
      // ERR_FILE_NOT_FOUND), so prefix the trusted web-app base — same shape
      // openSidePanelForTab registers (`cwBase + CW_WEBAPP_APP_PATH + query`).
      const settleUrl = getCwWebappBaseUrl() + path
      chrome.sidePanel.setOptions({ path: settleUrl, enabled: true })
      // eslint-disable-next-line no-console
      console.log('[CreatorWeave][bg] side panel settled at', settleUrl)
      sendResponse({ ok: true })
      return false
    }

    // ── Settle protocol: metadata recovery ──
    // After a reload triggered by the settle's own setOptions (or any other
    // navigation), the web app boots on a clean URL without ?binding=&origin
    // and asks for its launch metadata back. Answer ONLY to the panel
    // document (sender.tab undefined); if the settled binding still exists
    // we rebind to it so WebMCP/page-context flows keep working.
    if (message.type === 'cw_side_panel_get_launch_metadata') {
      // SECURITY: see cw_side_panel_settle above — panel document only.
      if (_sender.tab !== undefined) {
        sendResponse({ ok: false })
        return false
      }
      const state = _panelSettleState
      if (!state || typeof state.bindingId !== 'string') {
        sendResponse({ ok: false })
        return false
      }
      void sidePanelBindings.resolve(state.bindingId).then((binding) => {
        if (binding && Number.isSafeInteger(binding.tabId)) {
          // Re-bind the recovered binding id to its tab (idempotent).
          rememberSidePanelBinding(state.bindingId, binding.tabId)
        }
        sendResponse({
          ok: true,
          binding: state.bindingId,
          hostname: typeof state.hostname === 'string' ? state.hostname : null,
          settledPath: typeof state.settledPath === 'string' ? state.settledPath : null,
        })
      }).catch(() => {
        sendResponse({ ok: true, binding: state.bindingId, hostname: null, settledPath: null })
      })
      return true // async sendResponse
    }

    // ── Floating-button click hand-off ──
    // The floating button lives in a content script on a third-party page, so
    // it cannot report analytics itself. It records the click (see
    // openSidePanelForTab) and the panel's web app pulls it here on boot, then
    // reports `eo2weave_floating_btn` through its own analytics module.
    //
    // Pull, not push: at click time the panel does not exist yet, so a
    // broadcast would have no listener. Pulling also makes the hand-off
    // exactly-once without any dedupe bookkeeping — the read clears the field.
    //
    // SECURITY: panel document only (sender.tab undefined for extension-page
    // documents, defined for content-script relays on any web page). Without
    // this check any page could drain another session's pending click.
    if (message.type === 'cw_side_panel_take_floating_click') {
      if (_sender.tab !== undefined) {
        sendResponse({ ok: false })
        return false
      }
      const state = _panelSettleState
      const pending = state?.floatingClick
      if (!state || !pending) {
        sendResponse({ ok: false })
        return false
      }
      // Consume unconditionally, even when stale: a click left over from a
      // failed open must never surface on a later, unrelated session.
      delete state.floatingClick
      persistPanelSettleState()
      const FRESH_MS = 2 * 60 * 1000
      if (typeof pending.at !== 'number' || Date.now() - pending.at > FRESH_MS) {
        sendResponse({ ok: false })
        return false
      }
      sendResponse({
        ok: true,
        hostname: typeof pending.hostname === 'string' ? pending.hostname : null,
      })
      return false
    }

    if (message.type === 'cw_side_panel_get_state') {
      const respond = () => {
        sendResponse({ ok: true, global: true, globalOpen: _globalPanelOpenState.open })
      }
      if (_globalPanelOpenState.hydrated) {
        respond()
      } else {
        _hydration.then(respond)
        return true // async sendResponse
      }
      return false
    }

    if (message.type === 'cw_side_panel_toggle' || message.type === 'cw_side_panel_open') {
      const tabId = _sender?.tab?.id
      if (typeof tabId !== 'number') return false

      // #487: the open path answers ASYNCHRONOUSLY once chrome.sidePanel.open
      // settles, so the sendResponse channel must stay open. Without `true`
      // the channel would close when this listener returns false and the
      // failure reply would never reach the content script's fallback.
      const keepChannelOpen = message.type === 'cw_side_panel_open'

      // ── Edge: window-scoped toggle ──
      // The panel belongs to the WINDOW, not to the tab that opened it, so
      // ANY tab's floating button toggles the same panel. Deliberately NO
      // rebinding when the panel is already open: a new binding + a
      // setOptions path swap would reload the panel's web app and wipe its
      // conversation state. Closing keeps it simple — the next click re-opens
      // bound to the then-current tab.
      // Decision data: the in-memory flag is FRESH once startup hydration
      // completed AND the onOpened/onClosed listeners keep it accurate, so
      // the common case decides SYNCHRONOUSLY — preserving the user-gesture
      // call stack for open() (an unconditional async read risked breaking
      // the gesture hop). Only the rare SW-cold-start race (message arrives
      // before hydration finishes) awaits the hydration promise; that read
      // is ~ms and stays inside the transient-activation window.
      const decide = (open: boolean): void => {
        if (open && message.type === 'cw_side_panel_open') {
          // Opening from a site must preserve the current conversation.
          const windowId = _sender?.tab?.windowId
          const args: chrome.sidePanel.OpenOptions =
            typeof windowId === 'number' ? { windowId } : { tabId }
          chrome.sidePanel.open(args).then(() => {
            sendResponse({ ok: true })
          }).catch((err: unknown) => {
            console.warn('[CreatorWeave] Side panel open failed:', err)
            // The content script already ran event.preventDefault() to keep the
            // user gesture alive, so a silent failure would leave the user with
            // NEITHER the side panel NOR the link destination (#487). Report the
            // failure so the launcher can follow the link as a fallback.
            sendResponse({ ok: false })
          })
          return
        }
        if (open) {
          chrome.sidePanel.setOptions({ enabled: false })
          setGlobalPanelOpen(false)
          // eslint-disable-next-line no-console
          console.log('[CreatorWeave][bg] side panel closed (toggle)', { tabId })
          return
        }
        openSidePanelForTab(
          tabId,
          typeof message.url === 'string' ? message.url : '',
          typeof _sender?.tab?.windowId === 'number' ? _sender.tab.windowId : undefined,
          // The launcher waits for the launch outcome to decide whether to
          // restore the link navigation (#487).
          ok => sendResponse({ ok }),
          // Reaching here means the panel was CLOSED, so this click is what
          // opened it. Record the click for the web app to pull on boot and
          // report as `eo2weave_floating_btn`. Derived from the same URL as
          // the settle state's hostname so the two can never disagree.
          {
            hostname: (() => {
              try { return new URL(String(message.url || '')).hostname } catch { return null }
            })(),
          },
        )
      }
      if (_globalPanelOpenState.hydrated) {
        decide(_globalPanelOpenState.open)
      } else {
        _hydration.then(() => decide(_globalPanelOpenState.open))
      }
      return keepChannelOpen
    }

    // ── Side panel: binding registration, from the popup CTA ──
    // The popup calls chrome.sidePanel.open() DIRECTLY (in its own click
    // handler) because the user gesture required by open() does NOT survive
    // the popup → background message hop (it does for the floating button's
    // content-script click → background hop, which is the documented special
    // case this listener was built for). The popup still needs the binding
    // registered here (storage) and the panel session initialized (settle
    // state) so the floating button's toggle semantics stay correct.
    // Fire-and-forget from the popup: storage.local writes settle in ~ms,
    // while the panel's web app resolves the binding much later (at the
    // first page-context pull), so the race window is negligible.
    if (message.type === 'cw_side_panel_register_binding') {
      const bindingId = message.bindingId
      const tabId = message.tabId
      if (typeof bindingId !== 'string' || typeof tabId !== 'number') {
        sendResponse({ ok: false, error: 'missing bindingId or tabId' })
        return false
      }
      rememberSidePanelBinding(bindingId, tabId)
      // Settle protocol: the popup opens the panel directly, so this is
      // where the panel session starts — reset settle state exactly like the
      // floating-button path does in openSidePanelForTab.
      _panelSettleState = {
        bindingId,
        hostname: (() => {
          try { return new URL(String(message.origin || '')).hostname } catch { return null }
        })(),
        settledPath: null,
      }
      persistPanelSettleState()
      sendResponse({ ok: true })
      return false
    }

    void (async () => {
      try {
        if (message.type === 'extension_get_version') {
          try {
            const manifest = chrome.runtime.getManifest()
            const extensionId = chrome.runtime.id
            let installType: ExtensionInstallType = 'unknown'
            try {
              // getSelf is read-only. Some Chromium builds expose it without
              // the broad management permission; failure degrades safely.
              const self = await chrome.management.getSelf()
              const reportedInstallType = self?.installType
              if (
                reportedInstallType === 'admin' ||
                reportedInstallType === 'development' ||
                reportedInstallType === 'normal' ||
                reportedInstallType === 'sideload' ||
                reportedInstallType === 'other'
              ) {
                installType = reportedInstallType
              }
            } catch {
              // Keep version detection compatible when management is unavailable.
            }
            sendResponse({
              ok: true,
              version: manifest.version,
              extensionId,
              installType,
              distribution: classifyExtensionDistribution(extensionId, installType),
            })
          } catch (err: any) {
            sendResponse({ ok: false, error: err?.message || String(err) })
          }
          return
        }

        if (message.type === 'web_search' || message.type === 'web_fetch' || message.type === 'web_fetch_render') {
          // SECURITY: these handlers make background fetches with the
          // extension's <all_urls> host permissions. injected.content.ts runs
          // on every page and relays page-side window.postMessage into this
          // listener, so without a gate ANY web page could use the extension
          // as a CORS/Intranet proxy (read localhost/LAN responses and exfil
          // them). Same trust boundary as native_host_call below: only the
          // EO2Weave web app origins and the extension's own pages may drive
          // background fetches. The sender URL is browser-verified and
          // cannot be forged by page scripts.
          const bridgeSenderUrl = _sender?.url ?? ''
          const isOwnPage =
            bridgeSenderUrl.startsWith('chrome-extension://') && _sender?.id === chrome.runtime.id
          if (!isOwnPage && !isTrustedCreatorWeaveSenderUrl(bridgeSenderUrl)) {
            sendResponse({
              ok: false,
              errorCode: 'UNAUTHORIZED_SENDER',
              error: `${message.type} from untrusted sender: ${bridgeSenderUrl || '(no url)'}`,
            })
            return
          }
          if (message.type === 'web_search') {
            sendResponse(await handleSearch(message));
            return;
          }
          if (message.type === 'web_fetch') {
            sendResponse(await handleFetch(message));
            return;
          }
          sendResponse(await handleFetchRender(message));
          return;
        }

        // ── Workspace Assistant: pull page context from upstream tab ──
        //
        // CreatorWeave side panel sends {type:'requestBoundPageContext'}.
        // We execute in the upstream tab's MAIN world and combine two sources:
        //   - __cwUpstreamPage.{getUrl,getTitle,getSelectedText}   ← OUR content script
        //     (upstream-page.content.ts), present on ALL URLs (matches
        //     <all_urls>). Reads generic page metadata directly. Fresh at
        //     every call (no URL-params snapshot). This is what we own.
        //   - __sidePanelContextProvider.getContext()   ← OPTIONAL upstream
        //     provider (per docs/developer/guides/side-panel-context-provider.md).
        //     Yields business-specific fields (page_type, public_id, etc.).
        //     We don't parse its shape.
        //
        // Return shape: { url, title, selectedText, providerContext } | null
        // The split makes responsibility clear: url/title/selectedText are
        // "what we recorded", providerContext is "what the upstream site told us".
        if (message.type === 'webmcp_package_optin_status' || message.type === 'webmcp_package_optin_enable') {
          // ── Side-panel package opt-in (issue #100) ──
          // The side panel asks whether the BOUND upstream tab hosts a
          // builtin WebMCP package that is still disabled, and offers a
          // one-time opt-in. Package metadata only crosses the bridge; the
          // enable path re-derives the package from the live tab URL.
          const targetTabId = await resolveBoundSidePanelTab(_sender, message.binding)
          const handlePackageOptIn = createPackageOptInHandler({
            resolveBoundTab: async () => targetTabId,
          })
          await handlePackageOptIn(message as unknown as Record<string, unknown>, sendResponse)
          return
        }

        if (message.type === 'requestPageBodyText') {
          // Page-mode slash commands (/summary /titles on a page without a
          // selection): pull readable body text from the FOLLOWED tab (the
          // user's currently active tab — same target as page context).
          const bodyTabId = await resolvePageContextTab(_sender, message.binding)
          if (bodyTabId === null) {
            sendResponse(null)
            return
          }
          try {
            const results = await chrome.scripting.executeScript({
              target: { tabId: bodyTabId },
              world: 'MAIN',
              func: () => {
                // Clone-safe text extraction: skip script/style/nav noise.
                const clone = document.body.cloneNode(true) as HTMLElement
                clone
                  .querySelectorAll('script, style, noscript, nav, header, footer, svg')
                  .forEach((el) => el.remove())
                return (clone.innerText || clone.textContent || '')
                  .replace(/\n{3,}/g, '\n\n')
                  .trim()
                  .slice(0, 40000)
              },
            })
            const bodyResult = Array.isArray(results) ? results[0]?.result : null
            sendResponse(typeof bodyResult === 'string' ? bodyResult : null)
          } catch {
            sendResponse(null)
          }
          return
        }

        if (message.type === 'requestBoundPageContext') {
          // Page-context follow (user decision 2026-10-08): read the user's
          // CURRENTLY ACTIVE tab in the panel's window, not the tab the panel
          // was opened from. The project/binding still anchors to the opening
          // tab; only the content target follows the user's focus. This is
          // what makes "switch tab mid-conversation and keep chatting" work:
          // every LLM call pulls fresh context from wherever the user is now.
          const targetTabId = await resolvePageContextTab(_sender, message.binding)
          if (targetTabId === null) {
            sendResponse(null)
            return
          }
          // Extension pages and chrome:// targets cannot be scripted. Asking
          // anyway logged an error on every side-panel open (finding on
          // issue #237); answer "no context" instead.
          try {
            const targetUrl = (await chrome.tabs.get(targetTabId)).url ?? ''
            if (!/^https?:/i.test(targetUrl)) {
              sendResponse(null)
              return
            }
          } catch {
            sendResponse(null)
            return
          }
          try {
            const results = await chrome.scripting.executeScript({
              target: { tabId: targetTabId },
              world: 'MAIN',
              func: async () => {
                const w = window as unknown as {
                  __cwUpstreamPage?: {
                    getUrl?: () => unknown
                    getTitle?: () => unknown
                    getSelectedText?: () => unknown
                  }
                  __sidePanelContextProvider?: {
                    getContext?: () => unknown
                  }
                }

                // Our content script: URL / title / selected text.
                // Fall back to window.location / document / window.getSelection
                // if our content script didn't run (defensive against
                // races or future extensions).
                let url: string | null = null
                let title: string | null = null
                let selectedText: string | null = null
                const upstream = w.__cwUpstreamPage
                if (upstream) {
                  try {
                    const u = upstream.getUrl?.()
                    if (typeof u === 'string' && u) url = u
                  } catch {}
                  try {
                    const t = upstream.getTitle?.()
                    if (typeof t === 'string' && t) title = t
                  } catch {}
                  try {
                    const s = upstream.getSelectedText?.()
                    if (typeof s === 'string') selectedText = s
                  } catch {}
                }
                if (!url) url = window.location.href
                if (!title) title = document.title
                if (selectedText == null) {
                  try {
                    const sel = window.getSelection?.()
                    selectedText = sel ? sel.toString().trim() : ''
                  } catch {
                    selectedText = ''
                  }
                }

                // Upstream provider: business-specific context (optional).
                // Await the result so executeScript returns a resolved
                // plain value — NOT a Promise (executeScript uses
                // structured clone, which cannot serialize Promise).
                let providerContext: unknown = null
                const provider = w.__sidePanelContextProvider
                if (provider && typeof provider.getContext === 'function') {
                  try {
                    const ctx = provider.getContext()
                    providerContext = ctx && typeof (ctx as Promise<unknown>).then === 'function'
                      ? await (ctx as Promise<unknown>).catch(() => null)
                      : ctx ?? null
                  } catch {
                    providerContext = null
                  }
                }

                return { url, title, selectedText, providerContext }
              },
            })
            const result = Array.isArray(results) ? results[0]?.result : null
            // Attach the bound tab's id so the web app can scope WebMCP tools
            // to THIS tab. Same-hostname tabs in different apps (for example
            // jmail.world / and /messages) may expose different toolsets.
            const payload =
              result && typeof result === 'object'
                ? { ...(result as Record<string, unknown>), tabId: targetTabId }
                : result ?? null
            sendResponse(payload)
          } catch (err: any) {
            console.warn('[Background] requestBoundPageContext failed:', err?.message || err)
            sendResponse(null)
          }
          return
        }

        // ── Page Action Runner ─────────────────────────────────────────
        // CreatorWeave side panel sends
        //   { type: 'runBoundPageAction', action }
        // where `action` is a page-interaction primitive (snapshot /
        // click / fill / type / scroll / find_elements / text_content /
        // evaluate) defined in page-action-runner.content.ts.
        //
        // We execute in the upstream tab's MAIN world, where
        // `window.__cwPageAction.run(action)` is injected by our
        // page-action-runner content script.
        //
        // The extension boundary restricts this bridge to CreatorWeave's
        // trusted side-panel origin and extension-owned binding, preventing
        // untrusted webpages from invoking MAIN-world page actions. The agent
        // layer remains responsible for UI confirmation of write actions.
        if (message.type === 'runBoundPageAction') {
          // Total deadline = the page-side bridge timeout (sendToBridge, 300s
          // in injected.content.ts) measured from REQUEST RECEIPT — preflight
          // (binding + side-panel checks) must consume from the SAME budget
          // the caller's timer does, or a queued action could acquire the
          // lock after its caller has already timed out. Date.now() is the
          // only monotonic-enough clock available in an MV3 worker that can
          // also survive a mid-request service-worker restart well enough
          // for a 5-minute budget (restart resets are minutes-scale).
          const requestReceivedAt = Date.now()
          // The caller arms its own 300s bridge timeout in the PAGE world
          // (injected.content.ts sendToBridge) BEFORE the message crosses
          // postMessage → content script → chrome.runtime.sendMessage. When
          // that delivery takes measurable time, `requestReceivedAt` starts
          // the background's budget LATE and the background could acquire
          // the lock and start the action after the caller has already timed
          // out. The page therefore ships its absolute timeout epoch in the
          // payload; the background clamps the received value into a
          // plausible window (rejects far-past stamps as untrustworthy and
          // bounds the future slack) and uses the caller's deadline when
          // available, falling back to receipt + PAGE_ACTION_QUEUE_WAIT_MS.
          // The stamp is advisory (a liveness hint), not a trust boundary:
          // an attacker-controlled page value can only make the background
          // give up EARLIER (its own action, its own budget) — it can never
          // extend the budget past PAGE_ACTION_QUEUE_WAIT_MS from receipt.
          const callerDeadlineRaw = (message as { deadlineAt?: unknown }).deadlineAt
          const callerDeadlineAt = typeof callerDeadlineRaw === 'number' && Number.isFinite(callerDeadlineRaw)
            ? callerDeadlineRaw
            : undefined
          // Plausibility window for the page-supplied deadline stamp, clamped
          // by clampPageActionDeadline (page-action-request-identity.ts). The
          // stamp is advisory (a liveness hint), never a trust boundary:
          //   - within the window → HONORED BUT CAPPED: an unauthenticated
          //     page value can only make the background give up EARLIER (its
          //     own action, its own budget) — it can never extend the budget
          //     past receipt + PAGE_ACTION_QUEUE_WAIT_MS (the cap is
          //     min(supplied, receipt + window), so a page-supplied value
          //     near the window edge cannot revive an abandoned action into
          //     a longer wait);
          //   - OLDER than the window → the request was delayed in delivery
          //     past its own lifetime: its caller armed a 300s timeout that
          //     has already fired and abandoned the action, so the request
          //     is REJECTED outright (expiredInTransit) — replacing the
          //     stale deadline with a fresh receipt-based budget would let
          //     an abandoned action wait for the lock and execute against
          //     the tab with no listener left.
          const { deadlineAt, expiredInTransit } = clampPageActionDeadline(
            callerDeadlineAt,
            requestReceivedAt,
            PAGE_ACTION_QUEUE_WAIT_MS,
          )
          if (expiredInTransit) {
            sendResponse({
              ok: false,
              errorCode: 'PAGE_ACTION_EXPIRED_IN_TRANSIT',
              error: 'Page action rejected: the request arrived after its own deadline (delayed delivery past the caller\'s timeout window). The caller has already given up; nothing was executed.',
            })
            return
          }
          const targetTabId = await resolveBoundSidePanelTab(_sender, message.binding)
          if (targetTabId === null) {
            sendResponse({
              ok: false,
              errorCode: 'UNAUTHORIZED_TARGET',
              error: 'Page actions require a valid side-panel binding.',
            })
            return
          }

          const sidePanelOptions = await chrome.sidePanel.getOptions({ tabId: targetTabId })
          if (!sidePanelOptions.enabled) {
            sendResponse({
              ok: false,
              errorCode: 'UNAUTHORIZED_TARGET',
              error: 'Page actions require an open side panel for the target tab.',
            })
            return
          }

          const action = message.action
          if (!action || typeof action !== 'object') {
            sendResponse({ ok: false, errorCode: 'INVALID_REQUEST', error: 'runBoundPageAction requires { action: object }' })
            return
          }
          // Serialize the ENTIRE page-action flow (executeScript + CSP
            // fallback) on the same per-tab operation lock the CDP fallback
            // evaluator uses. Without this, a concurrent page action could
            // mutate the tab between an async evaluation's steps — the
            // fallback would observe or act on inconsistent page state.
            // maxQueueWaitMs: the page-side bridge gives up on this action
            // after 300s (injected.content.ts sendToBridge timeout for
            // runBoundPageAction) while the handler keeps waiting in the
            // queue. An action abandoned by its caller must not execute
            // later against the tab — so the wait itself carries the same
            // deadline, and a waiter that exceeds it rejects WITHOUT ever
            // starting its executeScript (cancellation before the effect,
            // the only cancelable stage: an in-flight executeScript cannot
            // be interrupted). A started action still runs to completion —
            // the lock ensures no later command overlaps it. The deadline
            // here is deliberately the SAME total budget as the bridge
            // timeout and starts no later than it (the preflight above is
            // bounded by fast, local checks — binding lookup + sidePanel
            // options — so any preflight time only makes this deadline
            // fire EARLIER in wall-clock terms than the caller's, never
            // later): an action whose caller has already timed out can
            // therefore never acquire the lock and start.
            let settled = false
            try {
            // Remaining budget for the queue wait = the caller's deadline
            // (see `deadlineAt` above) minus whatever the bridge delivery
            // AND preflight have already consumed. If the caller's timeout
            // has already passed, the remaining budget is <= 0 and
            // withTabLock rejects BEFORE racing the queue — an abandoned
            // action can never acquire the lock and start.
            const queueWaitBudget = deadlineAt - Date.now()
            // RETRY DEDUPE (unique request id per submission, threaded
            // through retries by the bridge caller): while the same
            // REQUEST (tab + caller-stamped request id) is in flight, the
            // retry joins the FIRST run's promise; if that run has
            // already SETTLED (started before the deadline, settled after
            // the caller timed out — its in-flight entry is gone), the
            // short-TTL settled cache still returns the recorded outcome
            // instead of executing the action a second time. Independent
            // submissions never collide: each has a unique id, and the
            // settled cache is keyed by that id (never by payload
            // content).
            const dedupeKey = pageActionDedupeKey(targetTabId, action)
            // RESTART-SAFE DEDUPE (chrome.storage.session): the in-memory
            // maps die with the service worker. A retry that arrives
            // after a SW restart would otherwise find no record and
            // RE-EXECUTE the action. The persisted record is checked
            // FIRST (it also covers the live-promise case): a settled
            // record replays its outcome, a still-inflight record with
            // no live promise means the run was INTERRUPTED by the
            // restart (outcome unknown — the action MAY have executed)
            // and fails structured instead of running again. Live-promise
            // joins below keep the exact join-until-settlement semantics.
            if (dedupeKey) {
              const persisted = await readDedupeRecord(dedupeKey)
              if (persisted?.kind === 'settled') {
                sendResponse(replayedSettledOutcome(persisted.entry) as Parameters<
                  typeof sendResponse
                >[0])
                return
              }
              if (persisted?.kind === 'inflight' && !pageActionInFlight.has(dedupeKey)) {
                sendResponse({
                  ok: false,
                  errorCode: 'PAGE_ACTION_RUN_INTERRUPTED',
                  error:
                    'The extension service worker restarted while this action was in flight; its outcome is unknown (the action MAY have executed once). Retry the action if its effect is still needed.',
                } as Parameters<typeof sendResponse>[0])
                return
              }
            }
            const inflight = dedupeKey ? pageActionInFlight.get(dedupeKey) : undefined
            if (inflight) {
              // Join until SETTLEMENT: the entry is removed when the run
              // settles (below), so any entry found here is a
              // still-running action — a retry joins it regardless of how
              // long it has been going.
              const shared = await inflight
              sendResponse(shared)
              return
            }
            if (dedupeKey) {
              prunePageActionSettled()
              const recorded = pageActionSettled.get(dedupeKey)
              if (recorded) {
                // Replay the stored ENVELOPE: an 'ok' entry replays the
                // recorded value verbatim; an 'error' entry (cached
                // rejection or corrupt/lost result) replays the
                // structured ok:false failure — never a bare undefined.
                sendResponse(replayedSettledOutcome(recorded) as Parameters<
                  typeof sendResponse
                >[0])
                return
              }
            }
            const executeAction = stripPageActionRequestId(action)
            // UNFORGABLE INJECTION OUTCOME: everything inside the MAIN-world
            // `run()` result is page-controlled — a hostile page can wrap
            // `window.__cwPageAction.run` and return a hand-crafted
            // { compileError, errorCode, error } triple (the wording is
            // public) AFTER executing the expression, trying to bait the
            // background into the CDP fallback and duplicate the side
            // effects. The page can never forge, though, whether OUR
            // injected function completed at all: executeScript either
            // RESOLVES (our function ran to completion inside the isolated
            // chrome.scripting machinery) or REJECTS with chrome's own error
            // text. That outcome is captured here, browser-side, and is the
            // sole gate for the CSP fallback below: the page's tagged result
            // fields corroborate WHICH failure occurred, but a fallback re-run
            // additionally requires our function to have COMPLETED — a page
            // that executed the expression and returned a forged tag does so
            // from inside a run() that resolved normally, so it can no longer
            // claim a compile-stage failure.
            let injectionFailedWithCspRejection = false
            // Pin the tab's navigation epoch BEFORE the executeScript: the
            // CSP fallback below re-checks it to prove the document that
            // reported the compile failure is still the one in the tab
            // (a cross-document navigation in between replaces it — the
            // post-hoc loaderId capture would otherwise capture the
            // REPLACEMENT document's identity and bless the stale run).
            const fallbackEpoch = tabNavigationEpoch(targetTabId)
            const runPromise: Promise<unknown> = withTabLock(targetTabId, async () => {
              settled = true
              let results: Array<{ result?: unknown }> | undefined
              try {
                results = await chrome.scripting.executeScript({
              target: { tabId: targetTabId },
              world: 'MAIN',
              func: async (a: unknown) => {
                const w = window as unknown as {
                  __cwPageAction?: { ready: boolean; run: (a: unknown) => Promise<unknown> }
                }
                const runner = w.__cwPageAction
                if (!runner?.ready || typeof runner.run !== 'function') {
                  return {
                    ok: false,
                    errorCode: 'RUNNER_NOT_READY',
                    error: 'Page action runner not injected in this tab. The page-action-runner content script may not have loaded (extension reload, restricted URL, or injection race).',
                  }
                }
                try {
                  return await runner.run(a)
                } catch (err: any) {
                  return {
                    ok: false,
                    errorCode: 'RUNNER_ERROR',
                    error: err?.message || String(err),
                  }
                }
              },
              args: [executeAction],
                })
              } catch (injectionErr: any) {
                // Our injected function never completed — the failure is
                // chrome's own (frame gone, host permission, or the CSP
                // refusal surfaced as an executeScript rejection). Only in
                // this browser-reported rejection can a CSP compile failure
                // be considered real; the message check below keeps ordinary
                // injection failures (closed tab, restricted URL) out.
                const message = injectionErr?.message || String(injectionErr)
                injectionFailedWithCspRejection = isCspCompileRejection(message)
                return {
                  ok: false,
                  errorCode: 'EXECUTE_SCRIPT_FAILED',
                  error: message,
                }
              }
            let result = Array.isArray(results) ? results[0]?.result : null
            // If the caller's deadline expired while the FIRST executeScript
            // was in flight, stop here: the CDP fallback below would hold
            // the lock for another full evaluation, and the caller has
            // already gone. STRUCTURED, not bare: this value is also what
            // the settlement handler caches for retry dedupe — a bare
            // `undefined` here would be flagged as a corrupt entry and
            // replayed to a joining retry as a meaningless failure. The
            // abandoned branch returns an explicit ok:false outcome so a
            // retry joining this shared run receives a real, structured
            // answer (the action DID run once).
            if (isExpired(deadlineAt)) {
              result = {
                ok: false,
                errorCode: 'PAGE_ACTION_ABANDONED',
                error: 'Page action abandoned: the caller\'s deadline expired while the action was in flight; the CSP fallback was not started.',
              }
              sendResponse(result)
              return
            }
            // Strict-CSP pages: the runner's `evaluate` action compiles the
            // expression with `new Function` in the page's MAIN world, which
            // the page's CSP can refuse. The runner tags that compile-stage
            // failure (thrown BEFORE any user code ran, so the expression is
            // side-effect-free and safe to re-run); fall back to the CDP
            // evaluation path, which injects through the debugger and is not
            // CSP-bound (#106). Same trade-off as the browser.eval fallback in
            // scripting-eval.ts: the debugger attaches (banner shows) — the
            // price of evaluating at all on such pages. User-code errors whose
            // message merely mentions CSP wording never carry the tag, so they
            // can never trigger a duplicate execution.
            //
            // FORGED-RESULT GUARD: the tagged fields live in the page's return
            // value and are therefore forgeable by a wrapped `run`. The
            // fallback additionally requires `injectionFailedWithCspRejection`
            // — the browser-side outcome of OUR executeScript call (an
            // injection rejection whose message matches the CSP wording).
            // A page that executed the expression and returned a forged tag
            // resolved our injected function normally, so the browser-side
            // flag stays false and the CDP re-run never happens: the decision
            // to re-run rests on a signal the page cannot fabricate.
            if (
              injectionFailedWithCspRejection &&
              result &&
              typeof result === 'object' &&
              (result as Record<string, unknown>).compileError === true &&
              (result as Record<string, unknown>).errorCode === 'CSP_BLOCKED_COMPILE' &&
              typeof (result as Record<string, unknown>).error === 'string' &&
              isCspCompileRejection((result as Record<string, unknown>).error as string) &&
              (action as { type?: string }).type === 'evaluate'
            ) {
              const expression = (action as { expression?: unknown }).expression
              // Document identity guard — TWO pinned signals, one for each
              // side of the compile failure:
              //
              // 1. EXECUTION EPOCH (this fix): the tab's navigation epoch is
              //    pinned BEFORE the executeScript that produced the compile
              //    failure and re-checked here. The epoch increments on every
              //    cross-document commit (tabs.onUpdated status=loading), so
              //    a navigation between the failed compile and this point —
              //    the window where the POST-HOC loaderId capture below can
              //    observe the REPLACEMENT document and bless it — fails
              //    closed. Same-document history changes (pushState / hash)
              //    never fire status=loading and never touch the epoch.
              //
              // 2. FRAME LOADER ID (existing): pinned right before the CDP
              //    dispatch and re-verified inside the evaluator at
              //    execution time — page scripts can neither read nor forge
              //    it (Page.getFrameTree).
              // The two pins bracket the whole compile→execute gap: the
              // epoch closes the post-failure capture window, the loader id
              // closes the capture-to-dispatch window.
              // CAPTURE STILL FAILS CLOSED: a null capture (navigation in
              // flight, tab gone, transport error) means the failed
              // document's identity could not be pinned — the fallback is
              // refused outright (undefined loaderId → the evaluator's
              // mismatch branch), never run against an unverified document.
              // An empty / whitespace-only expression is a VALID function
              // body (an empty body compiles fine and returns undefined) —
              // the MAIN-world path would have succeeded with it, so it must
              // NOT be refused here just because its compile error arrived
              // tagged. Route it through the fallback too: the CDP evaluation
              // of an empty body returns undefined, matching new Function.
              if (typeof expression === 'string') {
                if (navigationEpochChanged(targetTabId, fallbackEpoch)) {
                  result = {
                    ok: false,
                    errorCode: 'PAGE_ACTION_FALLBACK_REPLACED_DOCUMENT',
                    error:
                      'CSP fallback refused: the tab navigated or reloaded after the compile failure (the failed document was replaced); the expression was NOT run in the new document. Retry the action if still needed.',
                  }
                } else {
                // The capture waits on a debugger callback while HOLDING the
                // tab lock. Bound it by the caller's shared deadline (capped
                // at the fixed debugger-callback timeout): a stalled callback
                // must not keep the lock after the caller's deadline — the
                // caller is gone and can never receive the result. A zero
                // budget gives up immediately (null → the evaluator treats
                // it as a document mismatch and the fallback is refused,
                // fail closed).
                const compileLoaderId = await captureFrameLoaderId(
                  targetTabId,
                  boundedCaptureTimeoutMs(deadlineAt),
                )
                result = await evaluateBoundExpressionViaCdpUnlocked(
                  targetTabId,
                  expression,
                  compileLoaderId ?? undefined,
                  deadlineAt,
                )
                }
              }
            }
            return result
            }, { maxQueueWaitMs: Math.max(0, queueWaitBudget) })
            // Register the in-flight run for retry dedupe BEFORE awaiting it:
            // a retry that arrives while this run holds the lock joins the
            // shared promise instead of queueing a duplicate execution. On
            // SETTLEMENT the in-flight entry is removed and the outcome is
            // recorded in the short-TTL settled cache — a late retry (caller
            // timed out just before the run settled) replays the recorded
            // outcome instead of re-executing the action.
            if (dedupeKey) {
              pageActionInFlight.set(dedupeKey, runPromise)
              // Persist the START so a retry arriving after a SW restart
              // sees an 'inflight' record and NEVER re-executes the
              // action (the run dies with the old worker; the retry gets
              // the structured PAGE_ACTION_RUN_INTERRUPTED failure
              // instead of a duplicate side effect).
              void writeDedupeRecord(dedupeKey, { kind: 'inflight', startedAt: Date.now() })
              // SETTLEMENT RECORD — both branches cache an ENVELOPE:
              //   - rejection → a structured ok:false failure. The old
              //     `catch(() => {})` turned a rejected run into
              //     `undefined` and CACHED that; a retry then replayed
              //     a meaningless undefined as if the action had
              //     succeeded. The failure text keeps the root cause.
              //   - resolve → the recorded value wrapped by
              //     describeSettledOutcome, which flags a
              //     resolved-to-undefined run as a CORRUPT entry
              //     (explicit retryable error) instead of replaying
              //     `undefined` as a legitimate result: the runner
              //     always resolves with an object, so a bare
              //     undefined means the value was lost in transit.
              void runPromise
                .catch((err: unknown) => ({
                  ok: false,
                  errorCode: 'PAGE_ACTION_RUN_FAILED',
                  error: err instanceof Error ? err.message : String(err),
                }))
                .then((outcome) => {
                  const envelope = describeSettledOutcome(outcome)
                  if (pageActionInFlight.get(dedupeKey) === runPromise) {
                    pageActionInFlight.delete(dedupeKey)
                  }
                  prunePageActionSettled()
                  const settledAt = Date.now()
                  pageActionSettled.set(dedupeKey, { ...envelope, settledAt })
                  // Persist the SETTLED record (overwrites the inflight
                  // one) so a post-restart retry replays the outcome.
                  void writeDedupeRecord(dedupeKey, { kind: 'settled', entry: envelope, settledAt })
                })
            }
            const result: unknown = await runPromise
            settled = true
            sendResponse(result ?? { ok: false, errorCode: 'NO_RESULT', error: 'executeScript returned no result' })
            } catch (err: any) {
            if (!settled && err instanceof TabLockWaitTimeoutError) {
              // The action was abandoned while queued — its caller's bridge
              // request has already timed out (same 300s budget), so this
              // response is informational; the caller is gone. Crucially the
              // executeScript NEVER ran, so no side effect reaches the tab.
              sendResponse({
                ok: false,
                errorCode: 'PAGE_ACTION_ABANDONED',
                error: 'Page action abandoned: the operation queue for this tab did not grant the lock within the caller\'s timeout window; the action was NOT executed.',
              })
              return
            }
            // Common causes: tab gone, restricted URL (chrome://, web store),
            // host permission missing. Surface as structured error.
            sendResponse({
              ok: false,
              errorCode: 'EXECUTE_SCRIPT_FAILED',
              error: err?.message || String(err),
            })
            }
            return
        }

        // ── Capture Visible Tab ───────────────────────────────────────
        // Captures the visible area of the upstream tab as a PNG/JPEG data URL.
        // Uses chrome.tabs.captureVisibleTab (unlike the `browser` bash command,
        // this path does not attach the debugger, so no debug bar is shown). Only captures the current viewport — for
        // full-page capture, the agent should scroll + capture multiple times.
        if (message.type === 'captureBoundTab') {
          const targetTabId = await resolveBoundSidePanelTab(_sender, message.binding)
          if (targetTabId === null) {
            sendResponse({ ok: false, errorCode: 'UNAUTHORIZED_TARGET', error: 'Missing or invalid side-panel binding.' })
            return
          }
          const sidePanelOptions = await chrome.sidePanel.getOptions({ tabId: targetTabId })
          if (!sidePanelOptions.enabled) {
            sendResponse({
              ok: false,
              errorCode: 'UNAUTHORIZED_TARGET',
              error: 'Screenshots require an open side panel for the target tab.',
            })
            return
          }

          const format = message.format === 'jpeg' ? 'jpeg' : 'png'
          const quality = typeof message.quality === 'number' ? Math.max(0, Math.min(100, message.quality)) : undefined
          try {
            // Find the window that owns the target tab
            const tab = await chrome.tabs.get(targetTabId)
            if (!tab.active) {
              sendResponse({ ok: false, errorCode: 'TARGET_NOT_VISIBLE', error: 'The side-panel tab is not the visible tab in its window.' })
              return
            }
            const windowId = tab.windowId
            const dataUrl = await chrome.tabs.captureVisibleTab(windowId, {
              format,
              ...(quality !== undefined ? { quality } : {}),
            })
            sendResponse({ ok: true, dataUrl, format })
          } catch (err: any) {
            sendResponse({
              ok: false,
              errorCode: 'CAPTURE_FAILED',
              error: err?.message || String(err),
            })
          }
          return
        }

        if (message.type === 'mcp_proxy_fetch') {
          // SECURITY: same-family SSRF as the plugin-download stream (#148).
          // This content-script relay runs on <all_urls>, so ANY page can
          // post the bridge marker — gate on the same trusted-sender check
          // the other privileged handlers use, and refuse non-MCP-shaped
          // targets (see assertValidMcpEndpointUrl for why http+loopback is
          // deliberately allowed here).
          if (!isTrustedWebMCPSender(_sender)) {
            sendResponse({ ok: false, status: 0, error: 'mcp_proxy_fetch is only available to trusted WebMCP senders' });
            return;
          }
          const { url, method = 'POST', headers = {}, body = null, timeoutMs } = message;
          try {
            const endpoint = assertValidMcpEndpointUrl(String(url || ''));
            // SECURITY: redirects are re-validated per hop (fetch's default
            // redirect-following would bypass the SSRF checks above — the
            // same class fixed for plugin downloads in review round 7/8).
            const resp = await fetchMcpEndpointNoRedirects(endpoint.toString(), {
              method,
              headers,
              body,
              signal: AbortSignal.timeout(typeof timeoutMs === 'number' ? timeoutMs : CONFIG.TIMEOUT_MS),
            });
            const text = await resp.text();
            const responseHeaders: Record<string, string> = {};
            resp.headers.forEach((value, key) => {
              responseHeaders[key] = value;
            });
            sendResponse({ ok: resp.ok, status: resp.status, statusText: resp.statusText, headers: responseHeaders, text });
          } catch (err: any) {
            sendResponse({ ok: false, status: 0, error: err?.message || String(err) });
          }
          return;
        }

        // ── WebMCP registry feed (static content scripts) ──
        // Handled by the dedicated webmcp_bridge listener registered below —
        // returning here would synchronously sendResponse("Unknown message
        // type") and close the channel before the async handler can reply
        // (symptom: bridge toggle won't turn on, no visible error).
        if (message.type === 'webmcp_bridge_get_status' || message.type === 'webmcp_bridge_set_enabled') {
          return;
        }

        // Tab reports arrive from webmcp.content.ts (ISOLATED relay) with
        // the browser-verified sender.tab. Identity (tabId/hostname/title/
        // url/windowId) comes ONLY from _sender — the page payload carries
        // nothing but the validated tool list, so a hostile page cannot
        // forge reports about other tabs. Empty toolset → unregister.
        if (message.type === WEBMCP_TAB_REPORT_TYPE) {
          const tab = _sender?.tab;
          if (!tab || typeof tab.id !== 'number' || typeof tab.url !== 'string') {
            sendResponse({ ok: false, error: 'webmcp_tab_report requires a tab sender' });
            return;
          }
          let hostname = '';
          let origin = '';
          try {
            const parsed = new URL(tab.url);
            hostname = parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname : '';
            origin = parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : '';
          } catch {
            hostname = '';
            origin = '';
          }
          if (!hostname || !origin) {
            sendResponse({ ok: false, error: 'webmcp_tab_report sender is not an http(s) tab' });
            return;
          }
          const tools = Array.isArray(message.tools) ? message.tools : [];
          try {
            // Empty toolset → registerTab keeps the tab in the "seen" set
            // (so legacy probe skips it) while removing any stale entry.
            // unregisterTab is reserved for tab-close cleanup.
            await registerTab({
              tabId: tab.id,
              hostname,
              origin,
              tabTitle: tab.title || '',
              tabUrl: tab.url,
              windowId: tab.windowId,
              apiMode: typeof message.apiMode === 'string' ? message.apiMode : undefined,
              tools,
            });
            sendResponse({ ok: true });
          } catch (err: any) {
            sendResponse({ ok: false, error: err?.message || String(err) });
          }
          return;
        }

        if (message.type === 'webmcp_discover_tools') {
          if (!isTrustedWebMCPSender(_sender)) {
            sendResponse({
              ok: false,
              tools: [],
              scannedTabs: 0,
              discoveredTabs: 0,
              discoveredAt: Date.now(),
              errorCode: 'UNAUTHORIZED_SENDER',
              error: 'WebMCP discovery is available only to CreatorWeave',
            });
            return;
          }
          // Window scoping: a web page sender is scoped to ITS window via
          // sender.tab.windowId. The popup (no sender.tab) must scope itself
          // explicitly — it passes options.windowId from its own
          // chrome.windows.getCurrent(). Without this the popup's discover
          // returned a CROSS-WINDOW global list (“ghost” sites from other
          // windows). Only trusted extension-internal senders may override.
          const isExtensionInternalSender = !_sender?.tab;
          const bindingWindowId = await resolveSidePanelBindingWindowId(
            _sender,
            message?.options?.binding,
          );
          const senderWindowId = bindingWindowId
            ?? _sender?.tab?.windowId
            ?? (isExtensionInternalSender && typeof message?.options?.windowId === 'number'
              ? message.options.windowId
              : undefined);
          const response = await discoverWebMCPToolsInCurrentWindow(senderWindowId, message?.options?.force === true);
          // Authorization is enforced at DISCOVERY time: tools from disabled
          // hosts are filtered out entirely — a disabled site simply
          // does not exist for consumers. Unauthorized metadata (names,
          // schemas, source tabs) must not leak to pages either.
          // The popup is exempt: it needs the full picture to let the user
          // re-enable hidden sites, so it passes includeDisabled.
          if (response.ok) {
            const hostMap = await getHostAuthorizationMap();
            const annotated = annotateToolsWithHostAuthorization(
              response.tools || [],
              hostMap
            );
            // includeDisabled is honored ONLY for extension-internal senders
            // (popup/background pages have no sender.tab). Messages relayed
            // from web pages always carry sender.tab — even if a page forges
            // the flag, it is ignored here. Disabled tools must not exist
            // for web content.
            const isExtensionInternal = !_sender?.tab;
            const includeDisabled = isExtensionInternal && message?.options?.includeDisabled === true;
            (response as any).tools = includeDisabled
              ? annotated
              : annotated.filter((tool: any) => tool.hostEnabled !== false);
            if (response.diagnostics && !includeDisabled) {
              response.diagnostics = filterDiagnosticsByHostAuthorization(response.diagnostics, hostMap);
            }
          }
          sendResponse(response);
          return;
        }

        if (message.type === 'webmcp_get_host_authorization') {
          if (!isTrustedWebMCPSender(_sender)) {
            sendResponse({ ok: false, error: 'Unauthorized sender' });
            return;
          }
          const hostMap = await getHostAuthorizationMap();
          sendResponse({ ok: true, enabledByHost: hostMap });
          return;
        }

        if (message.type === 'webmcp_set_host_enabled') {
          if (!isTrustedWebMCPSender(_sender)) {
            sendResponse({ ok: false, error: 'Unauthorized sender' });
            return;
          }
          const hostname = typeof message.hostname === 'string' ? message.hostname : '';
          const enabled = message.enabled === true;
          if (!hostname) {
            sendResponse({ ok: false, error: 'hostname is required' });
            return;
          }
          try {
            const map = await setWebMCPHostEnabled(hostname, enabled);
            sendResponse({ ok: true, enabledByHost: map });
          } catch (err: any) {
            sendResponse({ ok: false, error: err?.message || String(err) });
          }
          return;
        }

        if (message.type === 'webmcp_invoke_tool') {
          if (!await isTrustedWebMCPTarget(_sender, message.targetTabId, message.binding)) {
            sendResponse({
              ok: false,
              origin: typeof message.origin === 'string' ? message.origin : '',
              hostname: '',
              toolName: typeof message.toolName === 'string' ? message.toolName : '',
              tabId: typeof message.targetTabId === 'number' ? message.targetTabId : undefined,
              errorCode: 'UNAUTHORIZED_TARGET',
              error: 'WebMCP invocation target is not authorized for this CreatorWeave session',
            });
            return;
          }
          sendResponse(await invokeWebMCPTool(message));
          return;
        }

        if (message.type === 'webmcp_plugin_download_finalize') {
          const transferId = typeof message.transferId === 'string' ? message.transferId : ''
          const savedPath = typeof message.savedPath === 'string' ? message.savedPath : ''
          if (!transferId) {
            sendResponse({ ok: false, error: 'Missing transferId for plugin download finalize' });
            return;
          }

          const existing = completedPluginDownloads.get(transferId)
          completedPluginDownloads.set(transferId, {
            completedAt: existing?.completedAt || Date.now(),
            savedPath: savedPath || existing?.savedPath,
          })

          await sleep(3000)
          sendResponse({ ok: true, transferId, savedPath: savedPath || existing?.savedPath })
          completedPluginDownloads.delete(transferId)
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_auth_start') {
          const resp = await fetch(CODEX!.DEVICEAUTH_USERCODE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ client_id: CODEX!.CODEX_CLIENT_ID }),
          });
          const { text, json } = await CODEX!.parseJsonSafe(resp);
          if (!resp.ok) {
            sendResponse({ ok: false, status: resp.status, error: json || text });
            return;
          }

          const data = {
            ...json,
            verification_uri: CODEX!.DEVICE_VERIFY_URL,
            verification_uri_complete: CODEX!.DEVICE_VERIFY_URL,
          };

          await CODEX!.savePendingCodexAuth({
            user_code: data.user_code,
            device_auth_id: data.device_auth_id,
            verification_uri: data.verification_uri,
            verification_uri_complete: data.verification_uri_complete,
            expires_at: Date.now() + (data.expires_in || 900) * 1000,
            interval: data.interval || 5,
          });

          await chrome.alarms.create(CODEX!.CODEX_AUTH_POLL_ALARM, { periodInMinutes: 1 });

          sendResponse({ ok: true, data });
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_auth_poll') {
          let deviceAuthId = message.deviceAuthId;
          let userCode = message.userCode;

          if (!deviceAuthId || !userCode) {
            const pending = await CODEX!.getPendingCodexAuth();
            deviceAuthId = pending?.device_auth_id;
            userCode = pending?.user_code;
          }

          if (!deviceAuthId || !userCode) {
            sendResponse({ ok: false, error: 'Missing device auth context, please start login again' });
            return;
          }

          const result = await CODEX!.pollCodexAuthOnce(deviceAuthId, userCode);
          sendResponse(result);
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_get_status') {
          let tokens = await CODEX!.getCodexTokens();
          const pending = await CODEX!.getPendingCodexAuth();
          let authState: string = 'idle';
          let authorized = false;

          if (tokens?.access_token) {
            // Check if access token is actually still valid (JWT exp)
            const payload = CODEX!.decodeJwtPayload(tokens.access_token);
            const expiresAt = payload?.exp ? payload.exp * 1000 : 0;
            const now = Date.now();

            if (expiresAt && now >= expiresAt - CODEX!.TOKEN_REFRESH_MARGIN_MS) {
              // Token expired or about to expire — try proactive refresh
              if (tokens.refresh_token) {
                try {
                  tokens = await CODEX!.refreshCodexAccessToken(tokens);
                  authState = 'authorized';
                  authorized = true;
                } catch {
                  // Refresh failed — token is expired
                  authState = 'expired';
                }
              } else {
                authState = 'expired';
              }
            } else {
              // Token still valid
              authState = 'authorized';
              authorized = true;
            }
          } else if (pending && pending.expires_at && pending.expires_at > Date.now()) {
            authState = 'pending';
          } else if (pending) {
            // Remove expired/orphaned device-code state so the popup cannot
            // keep polling an old login attempt forever.
            await CODEX!.clearPendingCodexAuth();
            if (tokens && !tokens.access_token) authState = 'expired';
          } else if (tokens && !tokens.access_token) {
            authState = 'expired';
          }

          let models: ReturnType<CodexBlockExports['parseCodexModels']> = [];
          let modelsEndpointProbe: Record<string, unknown> | null = null;
          if (authorized && tokens?.access_token) {
            const accessToken = tokens.access_token;
            if (codexModelsCache?.accessToken !== accessToken) {
              codexModelsCache = null;
            }
            if (codexModelsCache?.accessToken === accessToken && codexModelsCache.expiresAt > Date.now()) {
              models = codexModelsCache.models;
              // Mark reused probes as cached so a caller cannot read a stale
              // status as a fresh endpoint check.
              modelsEndpointProbe = { ...codexModelsCache.probe, cached: true };
            } else {
              const requestSequence = ++codexModelsRequestSequence;
              // The catalog uses the Codex client version (not the ChatGPT web
              // version). Keep this probe separate from the extension version.
              const url = `${CODEX!.CODEX_BACKEND_API_URL}/codex/models?client_version=0.156.1`;
              try {
                const response = await fetch(url, {
                  method: 'GET',
                  headers: CODEX!.codexHeaders(accessToken),
                  signal: AbortSignal.timeout(10000),
                });
                const body = await response.text();
                let parsed: unknown = null;
                try { parsed = JSON.parse(body); } catch { /* preserve status/content-type only */ }
                modelsEndpointProbe = {
                  url,
                  status: response.status,
                  ok: response.ok,
                  contentType: response.headers.get('content-type'),
                  // Only expose the response shape; never forward raw body data
                  // from an authenticated backend endpoint to the page.
                  responseKeys: parsed && typeof parsed === 'object' ? Object.keys(parsed) : [],
                };
                if (response.ok) {
                  models = CODEX!.parseCodexModels(parsed);
                  // Only the latest request may populate the shared cache, and
                  // only while the same token is still the current authorization
                  // (a logout and re-login can land between the read above and
                  // this write).
                  if (models.length > 0 && requestSequence === codexModelsRequestSequence) {
                    // The token read is an await, so a newer request or a fresh
                    // authorization can land in between. Keep its failure out of
                    // the endpoint probe: a storage hiccup is not an endpoint
                    // error.
                    let stillCurrent = false;
                    try {
                      const currentTokens = await CODEX!.getCodexTokens();
                      stillCurrent = requestSequence === codexModelsRequestSequence
                        && currentTokens?.access_token === accessToken;
                    } catch {
                      stillCurrent = false;
                    }
                    if (stillCurrent) {
                      codexModelsCache = {
                        accessToken,
                        models,
                        probe: modelsEndpointProbe,
                        expiresAt: Date.now() + CODEX_MODELS_CACHE_TTL_MS,
                      };
                    }
                  }
                }
              } catch (error) {
                modelsEndpointProbe = {
                  url,
                  error: error instanceof Error ? error.message : String(error),
                };
              }
            }
          } else {
            codexModelsCache = null;
            // Pending catalog responses must not restore an invalidated cache.
            codexModelsRequestSequence++;
          }
          sendResponse({
            ok: true,
            data: {
              authorized,
              authState,
              models,
              modelsEndpointProbe,
              updatedAt: tokens ? await chrome.storage.local.get('codex_token_saved_at').then(r => r.codex_token_saved_at || null) : null,
            },
          });
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_get_usage') {
          const { codex_usage } = await chrome.storage.local.get('codex_usage');
          sendResponse({ ok: true, data: codex_usage || null });
          return;
        }

        // Live quota query against /codex/usage. On success the snapshot is
        // persisted so `codex_get_usage` (and the web app) see fresh data too;
        // on failure we fall back to whatever snapshot is already stored so
        // the popup still renders instead of going blank.
        if (CODEX_OAUTH_ENABLED && message.type === 'codex_query_usage') {
          const tokens = await CODEX!.getCodexTokens();
          if (!tokens?.access_token) {
            sendResponse({ ok: false, errorCode: 'NOT_AUTHORIZED', status: 0, message: 'Not authorized. Please complete device code login first.' });
            return;
          }
          try {
            const live = await CODEX!.getCodexUsageLive(tokens);
            await CODEX!.persistCodexUsageLive(live);
            const { codex_usage } = await chrome.storage.local.get('codex_usage');
            sendResponse({ ok: true, data: codex_usage || null });
          } catch (err: any) {
            const { codex_usage } = await chrome.storage.local.get('codex_usage');
            console.warn('[Codex] Live usage query failed, falling back to snapshot:', String(err?.message || err));
            sendResponse({
              ok: Boolean(codex_usage),
              data: codex_usage || null,
              errorCode: codex_usage ? undefined : 'USAGE_QUERY_FAILED',
              status: 502,
              message: String(err?.message || err),
            });
          }
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_get_reset_credits_cached') {
          // Cached-only read for the popup's instant paint; may be null.
          chrome.storage.local.get('codex_reset_credits', function (res) {
            const entry = res && res.codex_reset_credits;
            sendResponse(entry && entry.data ? { ok: true, data: entry.data } : { ok: false });
          });
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_get_reset_credits') {
          const tokens = await CODEX!.getCodexTokens();
          if (!tokens?.access_token) {
            sendResponse({ ok: false, errorCode: 'NOT_AUTHORIZED', status: 0, message: 'Not authorized. Please complete device code login first.' });
            return;
          }
          try {
            const data = await CODEX!.getCodexResetCredits(tokens);
            sendResponse({ ok: true, data });
          } catch (err: any) {
            sendResponse({ ok: false, errorCode: 'RESET_CREDITS_UNAVAILABLE', status: 502, message: String(err?.message || err) });
          }
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_consume_reset_credit') {
          const tokens = await CODEX!.getCodexTokens();
          const creditId = typeof message.creditId === 'string' ? message.creditId : '';
          if (!tokens?.access_token) {
            sendResponse({ ok: false, errorCode: 'NOT_AUTHORIZED', status: 0, message: 'Not authorized. Please complete device code login first.' });
            return;
          }
          if (!creditId) {
            sendResponse({ ok: false, errorCode: 'MISSING_CREDIT_ID', status: 400, message: 'Missing reset credit id.' });
            return;
          }
          try {
            const data = await CODEX!.consumeCodexResetCredit(tokens, creditId);
            // Credit count changed — drop the stale cache so the next popup
            // open re-fetches instead of painting a consumed credit.
            await chrome.storage.local.remove('codex_reset_credits');
            sendResponse({ ok: true, data });
          } catch (err: any) {
            sendResponse({ ok: false, errorCode: 'RESET_CREDIT_CONSUME_FAILED', status: 502, message: String(err?.message || err) });
          }
          return;
        }

        if (CODEX_OAUTH_ENABLED && message.type === 'codex_proxy_fetch') {
          // SECURITY: this handler sends the user's Codex OAuth Bearer token.
          // It must never be reachable from arbitrary web pages, and the
          // destination must be pinned to the Codex backend — a caller cannot
          // be allowed to redirect the token to a URL of its choosing.
          // Same trust boundary as native_host_call: only EO2Weave web app
          // origins and the extension's own pages. The sender URL is
          // browser-verified and cannot be forged by page scripts.
          const codexSenderUrl = _sender?.url ?? ''
          const isOwnPage =
            codexSenderUrl.startsWith('chrome-extension://') && _sender?.id === chrome.runtime.id
          if (!isOwnPage && !isTrustedCreatorWeaveSenderUrl(codexSenderUrl)) {
            sendResponse({
              ok: false,
              errorCode: 'UNAUTHORIZED_SENDER',
              status: 403,
              message: `codex_proxy_fetch from untrusted sender: ${codexSenderUrl || '(no url)'}`,
            });
            return;
          }
          // Ignore caller-supplied URL overrides — token-bearing requests go
          // to the Codex backend endpoint only.
          const requestUrl = CODEX!.CODEX_RESPONSES_URL;
          let tokens = await CODEX!.getCodexTokens();
          if (!tokens?.access_token) {
            sendResponse({ ok: false, errorCode: 'NOT_AUTHORIZED', status: 0, message: 'Not authorized. Please complete device code login first.' });
            return;
          }
          const requestInit: RequestInit = {
            method: message.method || 'POST',
            body: message.body ? JSON.stringify(message.body) : undefined,
          };

          let resp = await fetch(requestUrl, {
            ...requestInit,
            headers: CODEX!.codexHeaders(tokens.access_token, message.headers || {}),
          });

          if (resp.status === 401 && tokens?.refresh_token) {
            try {
              tokens = await CODEX!.refreshCodexAccessToken(tokens);
              resp = await fetch(requestUrl, {
                ...requestInit,
                headers: CODEX!.codexHeaders(tokens.access_token!, message.headers || {}),
              });
            } catch (refreshErr) {
              sendResponse({ ok: false, errorCode: 'REAUTH_REQUIRED', status: 401, message: 'Token refresh failed. Please re-authorize in the extension popup.' });
              return;
            }
          }

          const text = await resp.text();
          sendResponse({ ok: resp.ok, status: resp.status, text });
          return;
        }

        // ── Schedule triggers ─────────────────────────────────────────────

        // NOTE: cw_side_panel_toggle is handled synchronously above
        // (before the async block) to preserve user gesture context for
        // chrome.sidePanel.open().

        if (message.type === 'cw_schedule_register_alarm') {
          // CreatorWeave page asks us to set an alarm for a schedule
          const { scheduleId, nextRunTime } = message as { scheduleId: string; nextRunTime: number }
          if (!scheduleId || typeof nextRunTime !== 'number') {
            sendResponse({ ok: false, error: 'Missing scheduleId or nextRunTime' })
            return
          }
          try {
            const alarmName = `sched_${scheduleId}`
            const delaySeconds = Math.max(1, Math.round((nextRunTime - Date.now()) / 1000))
            await chrome.alarms.create(alarmName, { delayInMinutes: delaySeconds / 60 })
            sendResponse({ ok: true, alarmName })
          } catch (err: any) {
            sendResponse({ ok: false, error: err?.message || String(err) })
          }
          return
        }

        if (message.type === 'cw_schedule_clear_alarm') {
          // CreatorWeave page asks us to clear an alarm for a schedule
          const { scheduleId } = message as { scheduleId: string }
          if (!scheduleId) {
            sendResponse({ ok: false, error: 'Missing scheduleId' })
            return
          }
          try {
            await chrome.alarms.clear(`sched_${scheduleId}`)
            sendResponse({ ok: true })
          } catch (err: any) {
            sendResponse({ ok: false, error: err?.message || String(err) })
          }
          return
        }

        if (message.type === 'cw_schedule_show_notification') {
          // CreatorWeave page asks us to show a desktop notification
          const { title, body } = message as { title: string; body: string }
          await showScheduleNotification({ title, body })
          sendResponse({ ok: true })
          return
        }

        if (message.type === 'cw_agent_show_notification') {
          // Agent-loop-complete notification — clicking it refocuses the
          // sender tab (see showAgentNotification above for rationale).
          const { title, body, conversationId } = message as {
            title: string
            body: string
            conversationId?: string
          }
          await showAgentNotification({
            title,
            body,
            conversationId,
            tabId: _sender?.tab?.id,
          })
          sendResponse({ ok: true })
          return
        }

        if (message.type === 'cw_schedule_disable_notification') {
          // CreatorWeave notifies us that a schedule was disabled (e.g., bound conversation deleted)
          const { scheduleId, reason } = message as { scheduleId: string; reason?: string }
          if (scheduleId) {
            try {
              await chrome.alarms.clear(`sched_${scheduleId}`)
            } catch { /* ignore */ }
          }
          await showScheduleNotification({
            title: '定时任务已暂停',
            body: reason ? `原因：${reason}` : '定时任务已被禁用',
          })
          sendResponse({ ok: true })
          return
        }

        if (message.type === 'native_host_call') {
          // SECURITY: native-host actions include direct disk writes
          // (write_file/delete_file), command execution (exec_sync/exec_start)
          // and exec-policy rewriting (set_execpolicy). This channel MUST NOT
          // be reachable from arbitrary web pages: injected.content.ts runs on
          // <all_urls>, so any page could otherwise relay privileged calls to
          // the host binary (e.g. flip execpolicy to allow-all) with no user
          // confirmation. Same trust boundary as resolveBoundSidePanelTab.
          // Allowed senders: the EO2Weave web app origins, plus the
          // extension's own pages (popup / side panel), whose sender.url is
          // chrome-extension://<own id>/....
          // NOTE: sender.id is NOT sufficient on its own — content-script
          // relays carry the extension id too; the sender URL is the
          // page-level trust anchor (browser-verified, not forgeable).
          const senderUrl = _sender?.url ?? ''
          const isExtensionOwnPage =
            senderUrl.startsWith('chrome-extension://') && _sender?.id === chrome.runtime.id
          if (!isExtensionOwnPage && !isTrustedCreatorWeaveSenderUrl(senderUrl)) {
            sendResponse({
              ok: false,
              errorCode: 'UNAUTHORIZED_SENDER',
              error: `native_host_call from untrusted sender: ${senderUrl || '(no url)'}`,
            })
            return
          }
          // Native Host: disk file I/O via Chrome Native Messaging
          // content.ts relays page payload fields at the top level
          // ({ type, ...payload }). Keep the nested-payload fallback for
          // direct/legacy callers, but never lose the current action field.
          const nestedPayload = message.payload as Record<string, any> | undefined
          const action = (message.action ?? nestedPayload?.action) as string
          const allowedActions = new Set([
            'ping', 'list_scopes', 'pick_folder', 'remove_scope',
            'stat_file', 'list_dir', 'read_file', 'read_file_at',
            'write_file', 'write_file_at', 'delete_file',
            'check_policy', 'exec_sync',
            'get_execpolicy', 'set_execpolicy',
            // Background process management
            'exec_start', 'exec_logs', 'exec_status', 'exec_stop', 'exec_list',
          ])
          if (!action || !allowedActions.has(action)) {
            sendResponse({ ok: false, error: `action not allowed: ${action || '(empty)'}` })
            return
          }
          try {
            const { type: _type, __agentWebBridge: _bridge, id: _id, payload: _payload, ...topLevelPayload } = message as Record<string, any>
            const nativePayload = message.action !== undefined ? topLevelPayload : nestedPayload
            const actionName = typeof nativePayload?.action === 'string' ? nativePayload.action : ''
            const configuredExecTimeoutSeconds =
              typeof nativePayload?.timeout === 'number' && nativePayload.timeout > 0
                ? nativePayload.timeout
                : 120
            // File operations should fail promptly when the host is broken,
            // but exec_sync and pick_folder are deliberately long-running:
            // the former has its own command timeout and the latter waits for
            // an explicit user choice. A single 20-second timeout for every
            // action incorrectly labels healthy work as a host failure.
            const NATIVE_HOST_TIMEOUT_MS = actionName === 'exec_sync'
              ? Math.max(20_000, configuredExecTimeoutSeconds * 1_000 + 5_000)
              : actionName === 'pick_folder'
                ? 5 * 60_000
                : 20_000
            const sendNativeMessageWithTimeout = () => new Promise<any>((resolve, reject) => {
              let settled = false
              const timer = setTimeout(() => {
                if (settled) return
                settled = true
                const timeoutError = new Error(`Native host did not respond within ${NATIVE_HOST_TIMEOUT_MS / 1000}s`)
                ;(timeoutError as Error & { code?: string }).code = 'NATIVE_HOST_TIMEOUT'
                reject(timeoutError)
              }, NATIVE_HOST_TIMEOUT_MS)
              chrome.runtime.sendNativeMessage(
                'com.creatorweave.nativehost',
                nativePayload as object,
                (response: any) => {
                  if (settled) return
                  settled = true
                  clearTimeout(timer)
                  const runtimeError = chrome.runtime.lastError
                  if (runtimeError) {
                    reject(new Error(String(runtimeError.message || runtimeError)))
                    return
                  }
                  resolve(response ?? { ok: false, error: 'Empty response from native host' })
                }
              )
            })
            const response = await sendNativeMessageWithTimeout()
            sendResponse(response)
          } catch (err: any) {
            sendResponse({
              ok: false,
              error: String(err?.message || err),
              errorCode: err?.code === 'NATIVE_HOST_TIMEOUT' ? 'NATIVE_HOST_TIMEOUT' : 'NATIVE_HOST_ERROR',
            })
          }
          return
        }

        sendResponse({ ok: false, error: `Unknown message type: ${String(message?.type || '')}` });
      } catch (err: any) {
        sendResponse({ ok: false, error: String(err?.message || err) });
      }
    })();

    return true;
  });

  // ── Port-based streaming bridge for Codex, page-outside MCP, and plugin download flows ──
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'agent_bridge_stream') return;
    let mcpNetworkStarted = false

    port.onMessage.addListener((message) => {
      if (CODEX_OAUTH_ENABLED && message.type === 'codex_image_generate') {
        if (!isTrustedWebMCPSender(port.sender)) {
          port.postMessage({ type: 'error', errorCode: 'UNAUTHORIZED_SENDER', message: 'Untrusted Codex image request sender' });
          port.disconnect();
          return;
        }
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(new Error('Image generation timed out')), 5 * 60 * 1000);
        port.onDisconnect.addListener(() => controller.abort());
        port.onMessage.addListener((control: { type?: string }) => {
          if (control?.type === 'cancel') controller.abort();
        });
        void (async () => {
          try {
            let tokens = await CODEX!.getCodexTokens();
            if (controller.signal.aborted) return;
            if (!tokens?.access_token) throw new Error('Not authorized. Please sign in to Codex.');
            const request = () => fetch('https://chatgpt.com/backend-api/codex/images/generations', {
              method: 'POST', body: JSON.stringify(message.body ?? {}),
              headers: CODEX!.codexHeaders(tokens!.access_token!), signal: controller.signal,
            });
            let response = await request();
            if (response.status === 401 && tokens.refresh_token && !controller.signal.aborted) {
              tokens = await CODEX!.refreshCodexAccessToken(tokens);
              if (controller.signal.aborted) return;
              response = await request();
            }
            const text = await response.text();
            if (!controller.signal.aborted) port.postMessage({ type: 'chunk', data: { ok: response.ok, status: response.status, text } });
          } catch (error) {
            if (!controller.signal.aborted) {
              try { port.postMessage({ type: 'error', errorCode: 'CODEX_IMAGE_ERROR', message: error instanceof Error ? error.message : String(error) }); } catch {}
            }
          } finally {
            clearTimeout(timeout);
            try { port.postMessage({ type: 'done' }); } catch {}
            try { port.disconnect(); } catch {}
          }
        })();
        return;
      }
      if (message.type === 'webmcp_plugin_download_stream') {
      (async () => {
        // SECURITY: the download stream runs a privileged background fetch.
        // The content-script relay runs on <all_urls>, so ANY page can post
        // the bridge marker and open this port — the marker is not a secret
        // (#148 review round 7: any webpage can read cross-origin responses).
        // Gate the port on the same trusted-sender check the message handlers
        // use (extension's own pages / CreatorWeave app origins only).
        if (!isTrustedWebMCPSender(port.sender)) {
          port.postMessage({
            type: 'error',
            errorCode: 'UNAUTHORIZED_PLUGIN_DOWNLOAD_SENDER',
            message: 'Plugin download stream is only available to trusted WebMCP senders',
          })
          try { port.disconnect() } catch {}
          return
        }
        const plan = message.plan as WebMCPPluginDownloadPlan | undefined
        if (!plan?.transferId || !plan.downloadUrl || !plan.savePath || !plan.fileName) {
          port.postMessage({
            type: 'error',
            errorCode: 'INVALID_PLUGIN_DOWNLOAD_PLAN',
            message: 'Missing transferId/downloadUrl/savePath/fileName for plugin download stream',
          })
          port.disconnect()
          return
        }

        let streamEndedWithError = false
        // Client disconnect or explicit cancel must ABORT the in-flight
        // fetch, not just stop forwarding frames — otherwise the remote
        // download keeps running in the background and the transfer
        // completes with no one listening (#139 review round 5: background
        // downloads keep running). The abort also removes the transfer
        // record: a cancelled download never counts as completed.
        const downloadAbort = new AbortController()
        const stopTransfer = (reason: string) => {
          downloadAbort.abort(new Error(reason))
          completedPluginDownloads.delete(plan.transferId)
        }
        const safePost = (payload: Record<string, unknown>) => {
          try {
            port.postMessage(payload)
            return true
          } catch {
            return false
          }
        }
        port.onDisconnect.addListener(() => {
          stopTransfer('plugin download stream client disconnected')
        })
        port.onMessage.addListener((controlMessage: { type?: string }) => {
          if (controlMessage?.type === 'cancel') {
            stopTransfer('plugin download stream cancelled')
          }
        })
        await streamPluginDownload(plan, (frame) => {
          if (frame.type === 'end') {
            completedPluginDownloads.set(plan.transferId, { completedAt: Date.now() })
          }
          const sent = safePost({ type: 'chunk', data: frame })
          if (!sent) {
            stopTransfer('plugin download stream client disconnected')
            return
          }
          if (frame.type === 'error') {
            streamEndedWithError = true
            safePost({ type: 'done' })
            try { port.disconnect() } catch {}
          }
        }, downloadAbort.signal)

        if (!streamEndedWithError) {
          safePost({ type: 'done' })
          try { port.disconnect() } catch {}
        }
      })()
      return
      }

      if (message.type === 'mcp_network_v2') {
        // Only the sender is gated here. Unlike mcp_proxy_fetch_stream (#148),
        // this relay deliberately does NOT apply assertValidMcpEndpointUrl:
        // self-hosted and intranet MCP servers are a supported deployment
        // (product decision), and they are unreachable through that validator.
        // Redirects stay refused inside the relay (redirect:'error'), so a
        // public endpoint still cannot bounce the fetch at a metadata host.
        if (!isTrustedWebMCPSender(port.sender)) {
          port.postMessage({
            type: 'error',
            errorCode: 'UNAUTHORIZED_MCP_PROXY_SENDER',
            message: 'MCP network stream is only available to trusted WebMCP senders',
          })
          try { port.disconnect() } catch {}
          return
        }
        if (mcpNetworkStarted) return
        mcpNetworkStarted = true
        relayMCPNetwork(port, message)
        return
      }

      if (message.type === 'mcp_proxy_fetch_stream') {
        // SECURITY: same-family SSRF as the plugin-download stream (#148).
        // Port senders are NOT authenticated by chrome.runtime.onConnect
        // (content.ts relays for any page), so gate on the same
        // trusted-sender check and URL validation as mcp_proxy_fetch.
        // http + loopback is deliberately allowed: MCP dev servers legitimately
        // run on localhost (see assertValidMcpEndpointUrl).
        if (!isTrustedWebMCPSender(port.sender)) {
          port.postMessage({
            type: 'error',
            errorCode: 'UNAUTHORIZED_MCP_PROXY_SENDER',
            message: 'MCP proxy stream is only available to trusted WebMCP senders',
          })
          try { port.disconnect() } catch {}
          return
        }
        (async () => {
          const { url, method = 'POST', headers = {}, body = null, timeoutMs } = message;
          const streamTimeoutMs = typeof timeoutMs === 'number' ? timeoutMs : 2 * 60 * 1000;
          try {
            assertValidMcpEndpointUrl(String(url || ''))
          } catch (err: any) {
            port.postMessage({ type: 'error', errorCode: 'INVALID_MCP_ENDPOINT_URL', message: String(err?.message || err) });
            try { port.disconnect(); } catch {}
            return;
          }
          let timeoutId = setTimeout(() => {
            port.postMessage({ type: 'error', errorCode: 'NETWORK_ERROR', message: `MCP stream request timed out (${Math.round(streamTimeoutMs / 1000)}s)` });
            try { port.disconnect(); } catch {}
          }, streamTimeoutMs);

          try {
            const resp = await fetchMcpEndpointNoRedirects(assertValidMcpEndpointUrl(String(url || '')).href, {
              method,
              headers,
              body,
              signal: AbortSignal.timeout(streamTimeoutMs),
            });

            const responseHeaders: Record<string, string> = {};
            resp.headers.forEach((value, key) => {
              responseHeaders[key] = value;
            });

            port.postMessage({
              type: 'chunk',
              data: {
                type: 'response_start',
                status: resp.status,
                statusText: resp.statusText,
                headers: responseHeaders,
              },
            });

            if (!resp.ok) {
              clearTimeout(timeoutId);
              const errText = await resp.text();
              port.postMessage({ type: 'error', errorCode: 'UPSTREAM_ERROR', status: resp.status, message: errText || resp.statusText });
              port.disconnect();
              return;
            }

            const reader = resp.body?.getReader();
            if (!reader) {
              clearTimeout(timeoutId);
              port.postMessage({ type: 'error', errorCode: 'NO_RESPONSE_BODY', message: 'No response body for MCP stream' });
              port.disconnect();
              return;
            }

            const decoder = new TextDecoder();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              const chunk = decoder.decode(value, { stream: true });
              port.postMessage({ type: 'chunk', data: { type: 'chunk', data: chunk } });
            }

            const remaining = decoder.decode();
            if (remaining) {
              port.postMessage({ type: 'chunk', data: { type: 'chunk', data: remaining } });
            }

            port.postMessage({ type: 'done' });
            clearTimeout(timeoutId);
            port.disconnect();
          } catch (err: any) {
            clearTimeout(timeoutId);
            port.postMessage({ type: 'error', errorCode: 'NETWORK_ERROR', message: String(err?.message || err) });
            port.disconnect();
          }
        })();
        return;
      }

      if (!CODEX_OAUTH_ENABLED || message.type !== 'codex_proxy_fetch_stream') return;

      // SECURITY: this streaming port sends the user's Codex OAuth Bearer
      // token. Pin the destination to the Codex backend endpoint and reject
      // callers we cannot trust. chrome.runtime.connect ports from content
      // scripts carry no sender URL, and content.ts relays port requests
      // from ANY page — so the URL override in message.url must be ignored
      // regardless of origin (fail-closed on destination).
      const requestUrl = CODEX!.CODEX_RESPONSES_URL;

      (async () => {
        const CODEX_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
        const CODEX_HARD_TIMEOUT_MS = 30 * 60 * 1000;
        const abortController = new AbortController();
        let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
        let idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
        let hardTimeoutId: ReturnType<typeof setTimeout> | null = null;
        let settled = false;
        let disconnected = false;

        const clearStreamTimeouts = () => {
          if (idleTimeoutId !== null) {
            clearTimeout(idleTimeoutId);
            idleTimeoutId = null;
          }
          if (hardTimeoutId !== null) {
            clearTimeout(hardTimeoutId);
            hardTimeoutId = null;
          }
        };

        const abortUpstream = (reason: Error) => {
          if (!abortController.signal.aborted) abortController.abort(reason);
          if (reader) void reader.cancel(reason).catch(() => {});
        };

        const safePost = (payload: Record<string, unknown>): boolean => {
          if (disconnected) return false;
          try {
            port.postMessage(payload);
            return true;
          } catch {
            disconnected = true;
            return false;
          }
        };

        const disconnectPort = () => {
          if (disconnected) return;
          try {
            port.disconnect();
          } catch {}
        };

        const stopWithoutReply = (reason: Error) => {
          if (settled) return;
          settled = true;
          clearStreamTimeouts();
          abortUpstream(reason);
          disconnectPort();
        };

        const failStream = (errorCode: string, message: string, status?: number) => {
          if (settled) return;
          settled = true;
          clearStreamTimeouts();
          abortUpstream(new Error(message));
          safePost({ type: 'error', errorCode, ...(status === undefined ? {} : { status }), message });
          disconnectPort();
        };

        const finishStream = () => {
          if (settled) return;
          settled = true;
          clearStreamTimeouts();
          safePost({ type: 'done' });
          disconnectPort();
        };

        const armIdleTimeout = () => {
          if (settled) return;
          if (idleTimeoutId !== null) clearTimeout(idleTimeoutId);
          idleTimeoutId = setTimeout(() => {
            failStream('STREAM_IDLE_TIMEOUT', 'Codex stream received no data for 10 minutes');
          }, CODEX_IDLE_TIMEOUT_MS);
        };

        port.onDisconnect.addListener(() => {
          disconnected = true;
          stopWithoutReply(new Error('Codex stream client disconnected'));
        });
        port.onMessage.addListener((controlMessage: { type?: string }) => {
          if (controlMessage?.type === 'cancel') {
            stopWithoutReply(new Error('Codex stream cancelled'));
          }
        });

        // The hard deadline is immutable; only the idle timeout is refreshed.
        armIdleTimeout();
        hardTimeoutId = setTimeout(() => {
          failStream('STREAM_HARD_TIMEOUT', 'Codex stream exceeded the 30-minute hard timeout');
        }, CODEX_HARD_TIMEOUT_MS);

        try {
          let tokens = await CODEX!.getCodexTokens();
          if (!tokens?.access_token) {
            failStream('NOT_AUTHORIZED', 'Not authorized. Please complete device code login first.');
            return;
          }

          const body = { ...(message.body || {}), stream: true };
          const fetchOptions = (accessToken: string): RequestInit => ({
            method: 'POST',
            body: JSON.stringify(body),
            headers: CODEX!.codexHeaders(accessToken, message.headers || {}),
            signal: abortController.signal,
          });

          let resp = await fetch(requestUrl, fetchOptions(tokens.access_token));

          // Auto-refresh on 401
          if (resp.status === 401 && tokens?.refresh_token) {
            try {
              await resp.body?.cancel();
              tokens = await CODEX!.refreshCodexAccessToken(tokens);
              if (settled) return;
              if (!tokens.access_token) {
                failStream('REAUTH_REQUIRED', 'Token refresh returned no access token. Please re-authorize in the extension popup.', 401);
                return;
              }
              resp = await fetch(requestUrl, fetchOptions(tokens.access_token));
            } catch (refreshErr) {
              if (!settled) {
                failStream('REAUTH_REQUIRED', 'Token refresh failed. Please re-authorize in the extension popup.', 401);
              }
              return;
            }
          }

          if (!resp.ok) {
            const errText = await resp.text();
            let errorCode = 'UPSTREAM_ERROR';
            if (resp.status === 400) errorCode = 'UPSTREAM_BAD_REQUEST';
            else if (resp.status === 429) errorCode = 'UPSTREAM_RATE_LIMITED';
            else if (resp.status >= 500) errorCode = 'UPSTREAM_SERVER_ERROR';
            failStream(errorCode, errText || resp.statusText, resp.status);
            return;
          }

          // Extract rate-limit headers before streaming body
          const rateLimitHeaders: Record<string, string> = {};
          const X_CODEX_PREFIXES = ['x-codex-primary', 'x-codex-secondary', 'x-codex-credits', 'x-codex-active-limit', 'x-codex-plan-type', 'x-codex-code-review', 'x-codex-review', 'x-code-review'];
          resp.headers.forEach((value, key) => {
            const lower = key.toLowerCase();
            if (X_CODEX_PREFIXES.some(p => lower.startsWith(p))) {
              rateLimitHeaders[lower] = value;
            }
          });
          if (Object.keys(rateLimitHeaders).length > 0) {
            // Save to storage for popup to read
            chrome.storage.local.set({
              codex_usage: {
                headers: rateLimitHeaders,
                updatedAt: Date.now(),
              },
            });
          }

          // Stream SSE chunks through the port. Every upstream chunk refreshes
          // the 10-minute idle timer; the 30-minute hard timer never moves.
          if (!resp.body) {
            failStream('NO_RESPONSE_BODY', 'No response body for Codex stream');
            return;
          }
          reader = resp.body.getReader();
          const decoder = new TextDecoder();

          while (!settled) {
            const { done, value } = await reader.read();
            if (done) break;
            armIdleTimeout();
            const chunk = decoder.decode(value, { stream: true });
            if (chunk && !safePost({ type: 'chunk', data: chunk })) {
              stopWithoutReply(new Error('Codex stream client disconnected'));
              return;
            }
          }

          if (settled) return;

          // Flush remaining bytes
          const remaining = decoder.decode();
          if (remaining && !safePost({ type: 'chunk', data: remaining })) {
            stopWithoutReply(new Error('Codex stream client disconnected'));
            return;
          }

          finishStream();
        } catch (err: any) {
          if (settled || abortController.signal.aborted) return;
          failStream('NETWORK_ERROR', String(err?.message || err));
        }
      })();
    });
  });
});
