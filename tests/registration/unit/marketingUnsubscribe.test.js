// The unsubscribe link of a marketing e-mail, the consent text it withdraws, and the digest link that
// shares its HMAC code: each token opens only its own switch.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { digestUnsubscribeToken, digestUnsubscribeValid } from '../../../supabase/functions/_shared/digestUnsubscribe.js'
import { marketingUnsubscribeToken, marketingUnsubscribeUrls, marketingUnsubscribeValid } from '../../../supabase/functions/_shared/marketingUnsubscribe.js'
import {
  MARKETING_CONSENT_BODY, MARKETING_CONSENT_LABEL, MARKETING_CONSENT_VERSION, marketingConsentFullText,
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
  it('is version 2026-12-30, word for word', () => {
    assert.equal(MARKETING_CONSENT_VERSION, '2026-12-30')
    assert.equal(MARKETING_CONSENT_LABEL, 'Chcę dostawać e-maile o nowościach, biegach i ofertach od LESZY.RUN')
    assert.equal(MARKETING_CONSENT_BODY, 'Zgadzam się, aby Wookiee Łukasz Górnicki, prowadzący serwis LESZY.RUN, wysyłał na adres e-mail mojego konta informacje handlowe i marketingowe: o funkcjach i usługach LESZY.RUN (w tym o zapisach online dla organizatorów), o biegach innych organizatorów i o ofertach partnerów serwisu, i w tym celu przetwarzał mój adres e-mail. Organizatorzy i partnerzy nie dostają mojego adresu. Zgodę mogę wycofać w każdej chwili linkiem w wiadomości albo w ustawieniach profilu. Brak zgody nie wpływa na konto, klub ani zapisy na biegi.')
    assert.equal(marketingConsentFullText(), `${MARKETING_CONSENT_LABEL}\n\n${MARKETING_CONSENT_BODY}`)
  })
})
