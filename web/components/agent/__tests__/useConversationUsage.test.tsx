/**
 * useConversationUsage — real aggregation/formatting, mocked stores.
 *
 * Complements the TopBar/Dialog tests, which mock this hook entirely and
 * assert on fixed label strings. Those pin PLACEMENT and structure; these pin
 * the NUMBERS: what comes out for a known set of messages must match
 * aggregateConversationUsage + formatTokens + formatCost, not a constant.
 */
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '@/agent/message-types'

const messagesRef: { current: Message[] } = { current: [] }

vi.mock('@/store/conversation.store', () => ({
  useConversationStore: (
    selector: (s: {
      activeConversationId: string
      conversations: { id: string; messages: Message[] }[]
    }) => unknown
  ) =>
    selector({
      activeConversationId: 'conv-1',
      conversations: [{ id: 'conv-1', messages: messagesRef.current }],
    }),
}))
vi.mock('@/lib/fx-rate', () => ({ useUsdToCnyRate: () => 7.2 }))
// Counting wrapper: the hook's aggregation pass calls `calculateUsageCost`
// once per priced record, and nothing else in the hook touches it (the
// formatting path goes through formatCost). Call count per render therefore
// equals the number of aggregation passes — see the #460 regression test.
vi.mock('@/agent/usage-cost', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/usage-cost')>()
  return {
    ...actual,
    calculateUsageCost: (...args: Parameters<typeof actual.calculateUsageCost>) => {
      usageCostCalls.count += 1
      return actual.calculateUsageCost(...args)
    },
  }
})
const usageCostCalls = { count: 0 }
vi.mock('@/lib/currency', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/currency')>()
  // Pin the display currency so the assertions don't depend on the build
  // region the test runner happens to inherit.
  return { ...actual, DISPLAY_CURRENCY: 'CNY' as const }
})

import {
  aggregateConversationUsage,
  formatUsageTokens,
  useConversationUsage,
} from '../useConversationUsage'

/** Priced request: 1k prompt (no cache) + 500 completion tokens. */
function pricedMessage(id = 'm1'): Message {
  return {
    id,
    role: 'assistant',
    content: '',
    usage: {
      promptTokens: 1000,
      completionTokens: 500,
      totalTokens: 1500,
      cacheReadTokens: 0,
      provider: 'llm-gateway',
      model: 'test-model',
      pricing: {
        inputPerMillionUsd: 1, // $1 / Mtok
        outputPerMillionUsd: 3, // $3 / Mtok
        cacheReadPerMillionUsd: 0,
        source: 'provider',
      },
    },
  } as unknown as Message
}

describe('aggregateConversationUsage', () => {
  it('sums tokens and costs across assistant messages with usage', () => {
    const messages = [pricedMessage('a'), pricedMessage('b')]
    const agg = aggregateConversationUsage(messages)
    expect(agg.input).toBe(2000)
    expect(agg.output).toBe(1000)
    expect(agg.cache).toBe(0)
    // (2000/1M)*$1 + (1000/1M)*$3 = $0.002 + $0.003
    expect(agg.inputCost).toBeCloseTo(0.002, 10)
    expect(agg.outputCost).toBeCloseTo(0.003, 10)
    expect(agg.unpricedRequests).toBe(0)
    expect(agg.models).toEqual(['test-model'])
  })

  it('keeps a total-only record: positive totalTokens with no component counts', () => {
    // Sourcery round-5: some providers report ONLY a total token count with no
    // input/output/cache breakdown. The old component-sum derivation produced
    // totalTokens 0 → the hook returned null → the entry vanished even though
    // the conversation genuinely consumed tokens.
    const m = pricedMessage('t1')
    ;(m.usage as { promptTokens: number }).promptTokens = 0
    ;(m.usage as { completionTokens: number }).completionTokens = 0
    ;(m.usage as { cacheReadTokens: number }).cacheReadTokens = 0
    ;(m.usage as { totalTokens: number }).totalTokens = 4200
    const agg = aggregateConversationUsage([m])
    expect(agg.storedTotalTokens).toBe(4200)
  })

  it('uses the larger of stored total vs component sum per record', () => {
    // Providers may report a total exceeding input+output+cache (untracked
    // billable classes); the stored total must win without double counting.
    const a = pricedMessage('a')
    ;(a.usage as { totalTokens: number }).totalTokens = 2000 // components: 1500 → stored wins
    const b = pricedMessage('b')
    ;(b.usage as { totalTokens: number }).totalTokens = 100 // components: 1500 → sum wins
    const agg = aggregateConversationUsage([a, b])
    expect(agg.storedTotalTokens).toBe(3500) // 2000 + 1500
    expect(agg.input).toBe(2000) // component sums stay untouched
  })

  it('skips all-zero usage records instead of flagging the conversation unpriced', () => {
    // Sourcery round 6 (#461): a persisted record with a usage object whose
    // every count is 0 consumed nothing — no cost is recoverable for it — so
    // it must NOT count into unpricedRequests and force the em-dash on a
    // conversation that also has priced records.
    const zero = pricedMessage('z1')
    ;(zero.usage as { promptTokens: number }).promptTokens = 0
    ;(zero.usage as { completionTokens: number }).completionTokens = 0
    ;(zero.usage as { cacheReadTokens: number }).cacheReadTokens = 0
    ;(zero.usage as { totalTokens: number }).totalTokens = 0
    const agg = aggregateConversationUsage([pricedMessage('p'), zero])
    expect(agg.unpricedRequests).toBe(0)
    expect(agg.unpricedModels).toEqual([])
    expect(agg.inputCost).toBeCloseTo(0.001, 10) // priced record only
    expect(agg.storedTotalTokens).toBe(1500) // the zero record adds nothing
  })

  it('counts unpriced requests instead of silently charging them 0', () => {
    const m = pricedMessage()
    ;(m.usage as { pricing?: unknown }).pricing = undefined
    ;(m.usage as { cost?: unknown }).cost = undefined
    const agg = aggregateConversationUsage([m])
    expect(agg.unpricedRequests).toBe(1)
    // The unpriced model is tracked separately so the notice can name it
    // without indicting priced models in a mixed conversation.
    expect(agg.unpricedModels).toEqual(['test-model'])
  })

  it('tracks which requests were unpriced per model in a mixed conversation', () => {
    const priced = pricedMessage('p1')
    const unpriced = pricedMessage('u1')
    ;(unpriced.usage as { model?: string }).model = 'mystery-model'
    ;(unpriced.usage as { pricing?: unknown }).pricing = undefined
    ;(unpriced.usage as { cost?: unknown }).cost = undefined
    const agg = aggregateConversationUsage([priced, unpriced])
    expect(agg.unpricedRequests).toBe(1)
    expect(agg.unpricedModels).toEqual(['mystery-model'])
    expect(agg.models).toEqual(['test-model', 'mystery-model'])
  })

  it('never reprices metadata-less records with the current settings model', () => {
    // A usage record whose provider/model were never stored is HISTORICAL
    // data: pricing it against whatever model happens to be selected NOW
    // would silently misprice old turns whenever settings changed. It must
    // land in unpricedRequests (em-dash) instead.
    const m = pricedMessage()
    ;(m.usage as { provider?: string }).provider = undefined
    ;(m.usage as { model?: string }).model = undefined
    ;(m.usage as { pricing?: unknown }).pricing = undefined
    ;(m.usage as { cost?: unknown }).cost = undefined
    const agg = aggregateConversationUsage([m])
    expect(agg.unpricedRequests).toBe(1)
    // The record itself carries no model name, so the set holds the
    // 'unknown' sentinel (added 2026-12 round 4: dropping it here left the
    // dialog's fallback naming a PRICED model as unpriced in mixed runs).
    expect(agg.unpricedModels).toEqual(['unknown'])
    expect(agg.models).toEqual([])
    expect(agg.inputCost).toBe(0)
    expect(agg.outputCost).toBe(0)
  })

  it('names the unknown sentinel, not a priced model, in a mixed conversation with a metadata-less request', () => {
    // The Sourcery round-4 case: priced glm-4.6 + unpriced record with NO
    // model metadata. Dropping the metadata-less request from unpricedModels
    // made unpricedModelLabel null → the dialog fell back to modelLabel and
    // indicted glm-4.6, which is actually priced.
    const priced = pricedMessage('p1') // test-model, priced
    const metadataless = pricedMessage('u1')
    ;(metadataless.usage as { provider?: string }).provider = undefined
    ;(metadataless.usage as { model?: string }).model = undefined
    ;(metadataless.usage as { pricing?: unknown }).pricing = undefined
    ;(metadataless.usage as { cost?: unknown }).cost = undefined
    const agg = aggregateConversationUsage([priced, metadataless])
    expect(agg.unpricedRequests).toBe(1)
    expect(agg.unpricedModels).toEqual(['unknown'])
    expect(agg.models).toEqual(['test-model'])
  })

  it('surfaces the unknown sentinel through useConversationUsage.unpricedModelLabel', () => {
    const priced = pricedMessage('p1')
    const metadataless = pricedMessage('u1')
    ;(metadataless.usage as { provider?: string }).provider = undefined
    ;(metadataless.usage as { model?: string }).model = undefined
    ;(metadataless.usage as { pricing?: unknown }).pricing = undefined
    ;(metadataless.usage as { cost?: unknown }).cost = undefined
    messagesRef.current = [priced, metadataless]
    const { result } = renderHook(() => useConversationUsage())
    expect(result.current!.totalCost).toBeNull()
    // Must NOT be 'test-model' — that model IS priced and is in the breakdown.
    expect(result.current!.unpricedModelLabel).toBe('unknown')
    expect(result.current!.unpricedModelLabel).not.toBe(result.current!.modelLabel)
  })

  it('ignores non-assistant messages and messages without usage', () => {
    const user: Message = { id: 'u1', role: 'user', content: 'hi' } as Message
    const assistant: Message = { id: 'a1', role: 'assistant', content: '' } as Message
    const agg = aggregateConversationUsage([user, assistant])
    expect(agg.input).toBe(0)
    expect(agg.output).toBe(0)
    expect(agg.models).toEqual([])
  })
})

describe('formatUsageTokens', () => {
  it('formats counts with the shared formatter, not fixed labels', () => {
    const agg = aggregateConversationUsage([pricedMessage()])
    const f = formatUsageTokens(agg)
    expect(f.input).toBe('1.00K') // 1000 → formatTokens boundary case
    expect(f.output).toBe('500')
  })
})

describe('useConversationUsage', () => {
  beforeEach(() => {
    messagesRef.current = []
    usageCostCalls.count = 0
  })

  it('surfaces a total-only record instead of returning null', () => {
    // Total-only record: entry must appear with the token total, cost em-dash
    // (a total without components cannot be priced per-component), no ¥0.00.
    const m = pricedMessage('t1')
    ;(m.usage as { promptTokens: number }).promptTokens = 0
    ;(m.usage as { completionTokens: number }).completionTokens = 0
    ;(m.usage as { cacheReadTokens: number }).cacheReadTokens = 0
    ;(m.usage as { totalTokens: number }).totalTokens = 4200
    messagesRef.current = [m]
    const { result } = renderHook(() => useConversationUsage())
    expect(result.current).not.toBeNull()
    expect(result.current!.totalTokens).toBe(4200)
    expect(result.current!.totalCost).toBeNull()
    expect(result.current!.amountLabel).toBeNull()
    expect(result.current!.formatted.total).toBeNull()
  })

  it('returns null when the conversation has no usage', () => {
    messagesRef.current = []
    const { result } = renderHook(() => useConversationUsage())
    expect(result.current).toBeNull()
  })

  it('prefixes the chip label with "~" — the top bar renders it bare', () => {
    messagesRef.current = [pricedMessage()]
    const { result } = renderHook(() => useConversationUsage())
    expect(result.current).not.toBeNull()
    // (1000/1M)*$1 + (500/1M)*$3 = $0.0025 → ¥0.018 at the pinned 7.2 rate.
    expect(result.current!.amountLabel).toMatch(/^~¥/)
    expect(result.current!.amountLabel).toBe('~¥0.018')
  })

  it('returns a null amountLabel when any request is unpriced', () => {
    const m = pricedMessage()
    ;(m.usage as { pricing?: unknown }).pricing = undefined
    ;(m.usage as { cost?: unknown }).cost = undefined
    messagesRef.current = [m]
    const { result } = renderHook(() => useConversationUsage())
    expect(result.current!.totalCost).toBeNull()
    expect(result.current!.amountLabel).toBeNull()
    // Per-part sums go null too: formatting a partial sum as an amount reads
    // as a total, and an all-unpriced run would have shown ¥0.00 = free.
    expect(result.current!.formatted.input).toBeNull()
    expect(result.current!.formatted.output).toBeNull()
    expect(result.current!.formatted.cache).toBeNull()
    expect(result.current!.formatted.total).toBeNull()
    expect(result.current!.unpricedModelLabel).toBe('test-model')
  })

  it('aggregates exactly once per render pass (issue #460)', () => {
    // Regression for #460: the hook used to run aggregateConversationUsage
    // twice per render (usage-existence memo + returned-usage memo), doubling
    // the streaming-time scan cost. calculateUsageCost runs once per priced
    // record per aggregation pass, so with 2 priced messages a single render
    // must produce exactly 2 calls — the old shape produced 4.
    messagesRef.current = [pricedMessage('a'), pricedMessage('b')]
    const { result } = renderHook(() => useConversationUsage())
    expect(result.current).not.toBeNull()
    expect(result.current!.totalTokens).toBe(3000)
    expect(usageCostCalls.count).toBe(2)
  })
})
