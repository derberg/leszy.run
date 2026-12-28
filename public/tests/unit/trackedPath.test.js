import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { initGa, sendPageView, trackedLocation, trackedPath } from '../../src/lib/trackedPath.js'

describe('trackedPath (what GA sees)', () => {
  it('a magic login link never sends the address or the code', () => {
    assert.equal(trackedPath('/login', '?email=ola%40x.pl&code=123456&from=%2Fprofil'), '/login?from=%2Fprofil')
    assert.equal(trackedPath('/login', '?email=ola%40x.pl&code=123456'), '/login')
    assert.equal(trackedPath('/login', '?from=%2Fzamowienie%2Fo1%3Fpopraw%3Dr2'), '/login?from=%2Fzamowienie%2Fo1')
    assert.equal(trackedPath('/zamowienie/o1', '?popraw=r2'), '/zamowienie/o1')
    assert.equal(trackedPath('/zgoda', '?zapis=r2'), '/zgoda')
    assert.equal(trackedPath('/login', '?from=%2Fzgoda%3Fzapis%3Dr2'), '/login?from=%2Fzgoda')
  })

  it('the order page keeps its id: opaque, and only the buyer’s session can open it (task 9 ruling)', () => {
    const path = '/zamowienie/0f8fad5b-d9cb-469f-a165-70867728950e'
    assert.equal(trackedPath(path, ''), path)
  })

  it('the searched bib stays out, other parameters stay in', () => {
    assert.equal(trackedPath('/events/x/results', '?nr=12&kategoria=k'), '/events/x/results?kategoria=k')
    assert.equal(trackedPath('/kalendarz', ''), '/kalendarz')
  })

  it('check-in and volunteer credentials stay out: p, t, pin', () => {
    assert.equal(trackedPath('/events/x/checkin', '?p=id&t=token'), '/events/x/checkin')
    assert.equal(trackedPath('/events/x/volunteer', '?checkpoint=cp&pin=1234567890'), '/events/x/volunteer?checkpoint=cp')
    assert.equal(
      trackedPath('/x', '?p=abc&t=tok&pin=123&email=a%40b.pl&code=1&nr=12&from=x'),
      '/x?from=x',
    )
  })

  it('a gift voucher code (?kod=, worth a whole entry) stays out', () => {
    assert.equal(trackedPath('/events/x', '?kod=NBK-7Q4M-X2'), '/events/x')
    assert.equal(trackedPath('/events/x/zapis/c1', '?kod=NBK-7Q4M-X2&z=1'), '/events/x/zapis/c1?z=1')
  })

  it('trackedLocation drops them from page_location too', () => {
    assert.equal(
      trackedLocation({ origin: 'https://www.leszy.run', pathname: '/events/x/checkin', search: '?p=id&t=token' }),
      'https://www.leszy.run/events/x/checkin',
    )
  })
})

describe('GA setup: every hit carries the cleaned page_location (final review M6)', () => {
  const loc = { origin: 'https://www.leszy.run', pathname: '/login', search: '?email=ola%40x.pl&code=123456&from=%2Fp' }
  const recorder = () => {
    const calls = []
    return { calls, gtag: (...args) => calls.push(args) }
  }

  it('trackedLocation is the origin plus the tracked path', () => {
    assert.equal(trackedLocation(loc), 'https://www.leszy.run/login?from=%2Fp')
  })

  it('initGa sets the cleaned page_location before config, so automatic events never see the raw address', () => {
    const { calls, gtag } = recorder()
    initGa(gtag, 'G-X', loc)
    const set = calls.findIndex((c) => c[0] === 'set')
    const config = calls.findIndex((c) => c[0] === 'config')
    assert.ok(set >= 0 && set < config, JSON.stringify(calls))
    assert.deepEqual(calls[set], ['set', { page_location: 'https://www.leszy.run/login?from=%2Fp' }])
    assert.deepEqual(calls[config], ['config', 'G-X', { send_page_view: false, page_location: 'https://www.leszy.run/login?from=%2Fp' }])
    assert.ok(!JSON.stringify(calls).includes('ola'), 'no address anywhere')
  })

  it('sendPageView updates the global page_location, then sends the page view', () => {
    const { calls, gtag } = recorder()
    sendPageView(gtag, loc, 'Logowanie')
    assert.deepEqual(calls, [
      ['set', { page_location: 'https://www.leszy.run/login?from=%2Fp' }],
      ['event', 'page_view', { page_path: '/login?from=%2Fp', page_location: 'https://www.leszy.run/login?from=%2Fp', page_title: 'Logowanie' }],
    ])
  })
})

describe('G-48 the consent link: its token travels in the fragment and GA never sees it (D4-7, D4-20)', () => {
  const token = 'Zx9_abcDEFghiJKLmnoPQRstuVWXyz0123456789-_A'

  it('sendPageView on /zgoda#<token> sends page_path /zgoda and a page_location with no #', () => {
    const calls = []
    const gtag = (...args) => calls.push(args)
    sendPageView(gtag, { origin: 'https://www.leszy.run', pathname: '/zgoda', search: '', hash: `#${token}` }, 'Zgoda')
    const view = calls.find((c) => c[0] === 'event')[2]
    assert.equal(view.page_path, '/zgoda')
    assert.equal(view.page_location, 'https://www.leszy.run/zgoda')
    assert.ok(!JSON.stringify(calls).includes('#'), JSON.stringify(calls))
    assert.ok(!JSON.stringify(calls).includes(token))
  })

  it('trackedLocation ignores a hash even when given one', () => {
    assert.equal(trackedLocation({ origin: 'https://www.leszy.run', pathname: '/zgoda', search: '', hash: '#abc' }), 'https://www.leszy.run/zgoda')
  })
})
