/**
 * Tests for the monthly-claim client contract (client-monthly-claim-
 * integration + monthly-claimable-credit docs).
 *
 * Covered contracts:
 * - fetchMonthlyClaim submits ONLY claim_month, with the Bearer header, and
 *   parses the receipt on 200.
 * - The error body's code/status/retriable surface on the thrown error.
 * - classifyMonthlyClaimError maps the documented matrix: 401 vs
 *   oidc_reauth_required, 409 claim_month_expired, 403 access_denied,
 *   retriable vs non-retriable billing_unavailable, 400 invalid_request.
 * - fetchRateLimits tolerates the new optional fields: a payload without
 *   monthly_claim / bonus_packages and with used_credit: null parses fine.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fetchMock = vi.fn<typeof fetch>()

vi.stubGlobal('fetch', fetchMock)

import {
  fetchMonthlyClaim,
  fetchRateLimits,
  classifyMonthlyClaimError,
  type RateLimitsResponse,
} from '@/agent/providers/llm-gateway-auth'

function okResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response
}

function errResponse(status: number, body: unknown): Response {
  return { ok: false, status, statusText: 'x', json: async () => body } as unknown as Response
}

const RECEIPT = {
  receipt: {
    claim_month: '2026-11',
    granted_credit: 100,
    debt_repaid_credit: 30,
    credited_credit: 70,
    lot_id: 'bonus:monthly:2026-11',
    claimed_at: '2026-11-26T12:00:00+08:00',
    expires_at: '2026-12-01T00:00:00+08:00',
  },
  available_credit: 70,
  bonus_credit: 70,
}

describe('fetchMonthlyClaim', () => {
  beforeEach(() => {
    fetchMock.mockReset()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('submits only claim_month with a Bearer header and parses the receipt', async () => {
    fetchMock.mockResolvedValue(okResponse(RECEIPT))
    const res = await fetchMonthlyClaim('https://gw.example', 'tok', '2026-11')

    expect(res.receipt.credited_credit).toBe(70)
    expect(res.available_credit).toBe(70)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://gw.example/v1/monthly-claim')
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok')
    expect(JSON.parse(String(init?.body))).toEqual({ claim_month: '2026-11' })
  })

  it('surfaces code/status/retriable from the documented error body', async () => {
    fetchMock.mockResolvedValue(
      errResponse(403, {
        code: 'access_denied',
        message: 'not claimable',
        retriable: false,
      })
    )
    await expect(fetchMonthlyClaim('https://gw.example', 'tok', '2026-11')).rejects.toMatchObject({
      code: 'access_denied',
      status: 403,
      retriable: false,
    })
  })
})

describe('classifyMonthlyClaimError', () => {
  it('maps plain 401 to unauthorized', () => {
    const e = Object.assign(new Error('expired'), {
      status: 401,
      code: 'unauthorized',
      retriable: false,
    })
    expect(classifyMonthlyClaimError(e)).toMatchObject({ ok: false, kind: 'unauthorized' })
  })

  it('maps 401 oidc_reauth_required to reauth_required', () => {
    const e = Object.assign(new Error('reauth'), {
      status: 401,
      code: 'oidc_reauth_required',
      retriable: false,
    })
    expect(classifyMonthlyClaimError(e)).toMatchObject({ ok: false, kind: 'reauth_required' })
  })

  it('maps 409 claim_month_expired to expired (retryable via re-read)', () => {
    const e = Object.assign(new Error('only current month'), {
      status: 409,
      code: 'claim_month_expired',
      retriable: false,
    })
    expect(classifyMonthlyClaimError(e)).toMatchObject({
      ok: false,
      kind: 'expired',
      retriable: true,
    })
  })

  it('maps 403 access_denied to denied (stop prompting)', () => {
    const e = Object.assign(new Error('denied'), {
      status: 403,
      code: 'access_denied',
      retriable: false,
    })
    expect(classifyMonthlyClaimError(e)).toMatchObject({
      ok: false,
      kind: 'denied',
      retriable: false,
    })
  })

  it('maps non-retriable 403 billing_unavailable to denied', () => {
    const e = Object.assign(new Error('billing'), {
      status: 403,
      code: 'billing_unavailable',
      retriable: false,
    })
    expect(classifyMonthlyClaimError(e)).toMatchObject({ ok: false, kind: 'denied' })
  })

  it('maps retriable 503 billing_unavailable to billing_unavailable', () => {
    const e = Object.assign(new Error('unavailable'), {
      status: 503,
      code: 'billing_unavailable',
      retriable: true,
    })
    expect(classifyMonthlyClaimError(e)).toMatchObject({
      ok: false,
      kind: 'billing_unavailable',
      retriable: true,
    })
  })

  it('maps 400 invalid_request to invalid_request (never retry)', () => {
    const e = Object.assign(new Error('bad request'), {
      status: 400,
      code: 'invalid_request',
      retriable: false,
    })
    expect(classifyMonthlyClaimError(e)).toMatchObject({
      ok: false,
      kind: 'invalid_request',
      retriable: false,
    })
  })

  it('maps unknown errors to unknown with conservative retriable', () => {
    expect(classifyMonthlyClaimError(new TypeError('network'))).toMatchObject({
      ok: false,
      kind: 'unknown',
      retriable: false,
    })
  })
})

describe('fetchRateLimits: new optional payload fields', () => {
  beforeEach(() => {
    fetchMock.mockReset()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('parses the current-branch payload with bonus packages and claim hint', async () => {
    const payload = {
      uid: 'u1',
      available_credit: 920,
      credit_usage: {
        topup_packages: [
          {
            package_id: 'topup:2026-10',
            source_type: 'payment',
            total_credit: 1000,
            used_credit: 150,
            remaining_credit: 850,
            remaining_percentage: 85.0,
            expires_at: '2027-10-01T00:00:00+08:00',
            status: 'active',
          },
        ],
        bonus_packages: [
          {
            package_id: 'bonus:monthly:2026-11',
            source_type: 'monthly_claim',
            total_credit: 100,
            used_credit: null,
            remaining_credit: 70,
            remaining_percentage: 70.0,
            expires_at: '2026-12-01T00:00:00+08:00',
            status: 'active',
          },
        ],
      },
      monthly_claim: { claim_month: '2026-11', status: 'not_claimed', claimable_credit: 400 },
    }
    fetchMock.mockResolvedValue(okResponse(payload))
    const res: RateLimitsResponse = await fetchRateLimits('https://gw.example', 'tok')
    expect(res.monthly_claim?.status).toBe('not_claimed')
    expect(res.credit_usage.bonus_packages?.[0].used_credit).toBeNull()
  })

  it('parses an old-gateway payload without monthly_claim/bonus_packages', async () => {
    fetchMock.mockResolvedValue(
      okResponse({
        uid: 'u1',
        available_credit: 10,
        credit_usage: { topup_packages: [] },
      })
    )
    const res = await fetchRateLimits('https://gw.example', 'tok')
    expect(res.monthly_claim).toBeUndefined()
    expect(res.credit_usage.bonus_packages).toBeUndefined()
  })
})
