// Plan 7 follow-up NB-4 (V-98): the edge side of the money switch, tested directly. flags.js
// `moneyFeaturesLive` decides for every money path of the edge functions, and `moneyLiveFor(req)`
// feeds it the function's own SUPABASE_URL, REGISTRATION_MONEY_TEST and the request's
// x-registration-money header. The public copy (public/src/lib/moneyFeatures.js) must answer the
// same for every address both of them know.
import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  MONEY_OFF_HEADER, MONEY_TEST_ENV, PAID_REGISTRATION_ENABLED, moneyFeaturesLive,
} from '../../../supabase/functions/_shared/registration/flags.js'
import {
  GIFT_FROM_TEST_ENV, GIFT_FROM_TEST_HEADER, giftVouchersFromFor, moneyLiveFor, moneySettingRefused, payloadWithoutMoneyFeatures,
  rawWithoutMoneyFeatures,
} from '../../../supabase/functions/_shared/registration/moneyLive.js'
import { GIFT_VOUCHERS_FROM } from '../../../supabase/functions/_shared/registration/giftVouchers.js'
import { moneyLiveForApi, withoutMoneyFeatures } from '../../../public/src/lib/moneyFeatures.js'

// [supabaseUrl, testSwitch, offHeader]: every address, test switch and header a request can carry.
// With PAID_REGISTRATION_ENABLED true the features are live for all of them: the local test switch
// and the x-registration-money header are only consulted while the flag is false.
const CASES = [
  // Production: the deployed project is https and has no test switch.
  ['https://abcdefghijklmnop.supabase.co', undefined, null],
  ['https://abcdefghijklmnop.supabase.co', 'on', null],
  ['https://abcdefghijklmnop.supabase.co', undefined, 'off'],
  ['https://127.0.0.1:54321', 'on', null],
  // The local test stack, with and without its switch.
  ['http://127.0.0.1:54321', undefined, null],
  ['http://127.0.0.1:54321', 'off', null],
  ['http://127.0.0.1:54321', 'on', null],
  ['http://localhost:54421', 'on', null],
  ['  http://127.0.0.1:54321/  ', 'on', null],
  ['http://127.0.0.1.evil.example:54321', 'on', null],
  [undefined, 'on', null],
  ['', undefined, null],
  // The off header is ignored by design once the flag is on.
  ['http://127.0.0.1:54321', 'on', 'off'],
  ['http://127.0.0.1:54321', 'on', 'on'],
]

describe('moneyFeaturesLive (edge, V-98)', () => {
  it('production: the flag is on', () => {
    assert.equal(PAID_REGISTRATION_ENABLED, true)
  })

  for (const [supabaseUrl, testSwitch, offHeader] of CASES) {
    it(`${JSON.stringify(supabaseUrl)} switch=${testSwitch} header=${offHeader} → live`, () => {
      assert.equal(moneyFeaturesLive({ supabaseUrl, testSwitch, offHeader }), true)
    })
  }

  it('no arguments at all → live', () => {
    assert.equal(moneyFeaturesLive(), true)
    assert.equal(moneyFeaturesLive({}), true)
  })

  it('the public copy answers the same for every case', () => {
    for (const [supabaseUrl, testSwitch, offHeader] of CASES) {
      const env = { VITE_SUPABASE_URL: supabaseUrl, ...(testSwitch === undefined ? {} : { REGISTRATION_MONEY_TEST: testSwitch }) }
      assert.equal(moneyLiveForApi(env, offHeader), true, JSON.stringify([supabaseUrl, testSwitch, offHeader]))
    }
    assert.equal(moneyLiveForApi(undefined, null), true)
  })
})

describe('moneyLiveFor(req) (edge, V-98)', () => {
  const saved = globalThis.Deno
  afterEach(() => {
    if (saved === undefined) delete globalThis.Deno
    else globalThis.Deno = saved
  })
  const withEnv = (vars) => {
    globalThis.Deno = { env: { get: (k) => vars[k] } }
  }
  const req = (headers = {}) => new Request('http://localhost/x', { method: 'POST', headers })

  it('production: an https SUPABASE_URL and no switch → live', () => {
    withEnv({ SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co' })
    assert.equal(moneyLiveFor(req()), true)
  })

  it('production: `x-registration-money: off` is ignored → still live', () => {
    withEnv({ SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co' })
    assert.equal(moneyLiveFor(req({ [MONEY_OFF_HEADER]: 'off' })), true)
  })

  it('the local test stack, with or without the switch and the off header → live', () => {
    withEnv({ SUPABASE_URL: 'http://127.0.0.1:54321', [MONEY_TEST_ENV]: 'on' })
    assert.equal(moneyLiveFor(req()), true)
    assert.equal(moneyLiveFor(req({ [MONEY_OFF_HEADER]: 'off' })), true)
    withEnv({ SUPABASE_URL: 'http://127.0.0.1:54321' })
    assert.equal(moneyLiveFor(req()), true)
  })

  it('outside Deno, or with no request → live', () => {
    delete globalThis.Deno
    assert.equal(moneyLiveFor(req()), true)
    assert.equal(moneyLiveFor(undefined), true)
  })
})

describe('the preview\'s strip (NB-3, V-97)', () => {
  it('rawWithoutMoneyFeatures is the public page\'s withoutMoneyFeatures', () => {
    const raw = { isCharity: true, donationsEnabled: true, extras: [{ id: 'x', name: 'Koszulka' }], name: 'Bieg',
      giftVouchers: { enabled: true, days: 30 } }
    assert.deepEqual(rawWithoutMoneyFeatures(raw), withoutMoneyFeatures(raw))
    assert.equal(rawWithoutMoneyFeatures(raw).giftVouchers.enabled, false)
    assert.equal(raw.extras.length, 1, 'the input is not changed')
    assert.equal(rawWithoutMoneyFeatures(null), null)
  })

  it('payloadWithoutMoneyFeatures drops staged extras and the staged donations switch, nothing else', () => {
    const payload = {
      basics: { donations_enabled: true, first_start_time: '10:15', is_charity: true },
      extras: { items: [{ name: 'Czapka' }] },
      competitions: { pricing_mode: 'free', items: [] },
    }
    assert.deepEqual(payloadWithoutMoneyFeatures(payload), {
      basics: { first_start_time: '10:15', is_charity: true },
      competitions: { pricing_mode: 'free', items: [] },
    })
    assert.equal(payload.basics.donations_enabled, true, 'the input is not changed')
    assert.ok(payload.extras)
    assert.deepEqual(payloadWithoutMoneyFeatures({ office: { hours: [] } }), { office: { hours: [] } })
    // A staged gift voucher switch goes; the rest of the payments section stays.
    const pay = { payments: { gift_vouchers_enabled: true, gift_voucher_days: 21, payment_window_hours: 24 } }
    assert.deepEqual(payloadWithoutMoneyFeatures(pay), { payments: { gift_voucher_days: 21, payment_window_hours: 24 } })
    assert.equal(pay.payments.gift_vouchers_enabled, true, 'the input is not changed')
    assert.equal(payloadWithoutMoneyFeatures(null), null)
  })
})

describe('giftVouchersFromFor(req): the sale start, moved only on the local test stack', () => {
  const saved = globalThis.Deno
  afterEach(() => {
    if (saved === undefined) delete globalThis.Deno
    else globalThis.Deno = saved
  })
  const withEnv = (vars) => {
    globalThis.Deno = { env: { get: (k) => vars[k] } }
  }
  const req = (headers = {}) => new Request('http://localhost/x', { method: 'POST', headers })
  const PAST = '2020-01-01T00:00:00+01:00'
  const TOMORROW = '2030-01-01T00:00:00+01:00'

  it('production ignores the env and the header', () => {
    withEnv({ SUPABASE_URL: 'https://abcdefghijklmnop.supabase.co', REGISTRATION_MONEY_TEST: 'on', [GIFT_FROM_TEST_ENV]: PAST })
    assert.equal(giftVouchersFromFor(req({ [GIFT_FROM_TEST_HEADER]: PAST })), GIFT_VOUCHERS_FROM)
  })

  it('a local stack without the test switch ignores them', () => {
    withEnv({ SUPABASE_URL: 'http://127.0.0.1:54321', [GIFT_FROM_TEST_ENV]: PAST })
    assert.equal(giftVouchersFromFor(req({ [GIFT_FROM_TEST_HEADER]: PAST })), GIFT_VOUCHERS_FROM)
  })

  it('the local test stack: the header, else the env, else the constant', () => {
    withEnv({ SUPABASE_URL: 'http://kong:8000', REGISTRATION_MONEY_TEST: 'on', [GIFT_FROM_TEST_ENV]: PAST })
    assert.equal(giftVouchersFromFor(req({ [GIFT_FROM_TEST_HEADER]: TOMORROW })), TOMORROW)
    assert.equal(giftVouchersFromFor(req()), PAST)
    withEnv({ SUPABASE_URL: 'http://kong:8000', REGISTRATION_MONEY_TEST: 'on' })
    assert.equal(giftVouchersFromFor(req()), GIFT_VOUCHERS_FROM)
  })
})

describe('moneySettingRefused (save-registration-section, the gift voucher switch)', () => {
  it('money off: turning „Vouchery na prezent” on is refused; turning it off, and every other payments field, is not', () => {
    assert.equal(moneySettingRefused('payments', { gift_vouchers_enabled: true, gift_voucher_days: 30 }, false), true)
    assert.equal(moneySettingRefused('payments', { gift_vouchers_enabled: false, gift_voucher_days: 30 }, false), false)
    assert.equal(moneySettingRefused('payments', { transfer_enabled: true, payment_window_hours: 24 }, false), false)
    assert.equal(moneySettingRefused('basics', { gift_vouchers_enabled: true }, false), false)
    assert.equal(moneySettingRefused('payments', null, false), false)
  })

  it('money live: nothing is refused', () => {
    assert.equal(moneySettingRefused('payments', { gift_vouchers_enabled: true }, true), false)
  })
})
