// The unsubscribe link of a marketing e-mail, the consent text it withdraws, and the digest link that
// shares its HMAC code: each token opens only its own switch.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { digestUnsubscribeToken, digestUnsubscribeValid } from '../../../supabase/functions/_shared/digestUnsubscribe.js'
import { marketingUnsubscribeToken, marketingUnsubscribeUrls, marketingUnsubscribeValid } from '../../../supabase/functions/_shared/marketingUnsubscribe.js'
import {
  MARKETING_CONSENT_BODY, MARKETING_CONSENT_CARD_NOTE, MARKETING_CONSENT_LABEL, MARKETING_CONSENT_QUESTION, MARKETING_CONSENT_VERSION, marketingConsentFullText,
} from '../../../supabase/functions/_shared/marketingConsentText.js'

const KEY = 'test-signing-key-not-real'
const ID = '00000000-0000-4000-8000-000000000001'

describe('marketing unsubscribe token', () => {
  it('opens only the profile it was made for, with the key it was made with', async () => {
    const t = await marketingUnsubscribeToken(ID, KEY)
    assert.match(t, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(await marketingUnsubscribeValid(ID, t, KEY), true)
    assert.equal(await marketingUnsubscribeValid('00000000-0000-4000-8000-000000000002', t, KEY), false)
    assert.equal(await marketingUnsubscribeValid(ID, t, 'another-key'), false)
    assert.equal(await marketingUnsubscribeValid(ID, t, ''), false, 'no key, no match')
    assert.equal(await marketingUnsubscribeValid('not-a-uuid', t, KEY), false)
    assert.equal(await marketingUnsubscribeValid(ID, undefined, KEY), false)
    await assert.rejects(marketingUnsubscribeToken(ID, ''), /no signing key/)
  })

  it('is refused on the digest link, and the digest token on the marketing link', async () => {
    assert.equal(await digestUnsubscribeValid(ID, await marketingUnsubscribeToken(ID, KEY), KEY), false)
    assert.equal(await marketingUnsubscribeValid(ID, await digestUnsubscribeToken(ID, KEY), KEY), false)
  })

  it('leaves the digest token as it was: links already sent keep working', async () => {
    assert.equal(await digestUnsubscribeToken(ID, KEY), 'UYgV__6jnVpojR0dInNowUDWXHv3o-3AxLvS-oOpFUo')
  })

  it('builds the page and the one-click address', () => {
    assert.deepEqual(marketingUnsubscribeUrls('https://www.leszy.run', ID, 'a_b-c'), {
      pageUrl: `https://www.leszy.run/wypisz-marketing?u=${ID}&t=a_b-c`,
      oneClickUrl: `https://www.leszy.run/edge/marketing-unsubscribe?u=${ID}&t=a_b-c`,
    })
  })
})

// Changing the text without a new version would file a consent under words the person never saw.
describe('marketing consent text', () => {
  it('is version 2027-01-01, word for word', () => {
    assert.equal(MARKETING_CONSENT_VERSION, '2027-01-01')
    assert.equal(MARKETING_CONSENT_QUESTION, 'Chcesz dostawać maile o nowościach, biegach i ofertach od LESZY.RUN?')
    assert.equal(MARKETING_CONSENT_LABEL, 'Chcę dostawać maile o nowościach, biegach i ofertach od LESZY.RUN')
    assert.equal(MARKETING_CONSENT_BODY, 'Partnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili.')
    assert.equal(MARKETING_CONSENT_CARD_NOTE, 'To coś innego niż cotygodniowe podsumowanie obserwowanych biegów.')
  })

  it('files what the place showed: the question and the note on a card, the label at a checkbox', () => {
    for (const source of ['registration', 'profile']) assert.equal(marketingConsentFullText(source), 'Chcesz dostawać maile o nowościach, biegach i ofertach od LESZY.RUN?\n\nPartnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili. To coś innego niż cotygodniowe podsumowanie obserwowanych biegów.')
    for (const source of ['onboarding', 'settings']) assert.equal(marketingConsentFullText(source), 'Chcę dostawać maile o nowościach, biegach i ofertach od LESZY.RUN\n\nPartnerzy nie dostaną Twojego adresu. Zrezygnujesz w każdej chwili.')
  })
})
