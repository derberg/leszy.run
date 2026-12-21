// checkVoucherCode (RA2/RB1's „Sprawdź”, RA1's voucher link): a check that never answers is given up
// after `timeoutMs` and counts like no connection ('unchecked'), as a 429 does, so RA1's placeholder
// never stays up.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { checkVoucherCode, KOD_CHECK_TIMEOUT_MS, NO_CONNECTION } from '../../src/lib/voucherCheck.js'

const ARGS = { slug: 'niebokros-2027', categoryId: 'c1', code: 'NBK-AB2C-D3EF' }

describe('checkVoucherCode', () => {
  it('a check that hangs is given up after timeoutMs: unchecked, like no connection, and the request is aborted', async () => {
    let signal = null
    const hang = (_name, _body, opts) => { signal = opts?.signal; return new Promise(() => {}) }
    const started = Date.now()
    const r = await checkVoucherCode(ARGS, hang, { timeoutMs: 20 })
    assert.deepEqual(r, { state: 'unchecked', note: NO_CONNECTION })
    assert.ok(Date.now() - started < 1000)
    assert.equal(signal?.aborted, true, 'the fetch is aborted')
  })

  it('a 429 is unchecked too (the same held-full rule), a refusal of the code is an error', async () => {
    const fail = (status) => async () => { throw Object.assign(new Error('Za dużo prób.'), { status }) }
    assert.deepEqual(await checkVoucherCode(ARGS, fail(429), { timeoutMs: 20 }), { state: 'unchecked', note: 'Za dużo prób.' })
    assert.deepEqual(await checkVoucherCode(ARGS, fail(422)), { state: 'error', error: 'Za dużo prób.' })
  })

  it('an answer in time is used; no timeout given, none is set', async () => {
    const ok = async (_n, _b, opts) => ({ data: { percent: 100, price: 0, holdsPlace: true, signal: opts?.signal ?? null } })
    assert.deepEqual(await checkVoucherCode(ARGS, ok, { timeoutMs: 1000 }), { state: 'ok', percent: 100, price: 0, holdsPlace: true })
    let seen = 'unset'
    await checkVoucherCode(ARGS, async (_n, _b, opts) => { seen = opts; return { data: { percent: 10, price: 9000 } } })
    assert.equal(seen, undefined)
    assert.equal(KOD_CHECK_TIMEOUT_MS, 8000)
  })
})
