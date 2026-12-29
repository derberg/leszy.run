import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createAuthStore } from '../../src/lib/authStore.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function storeWith(calls, { cache = null } = {}) {
  return createAuthStore({
    fetchUser: (o) => { const d = deferred(); calls.push({ ...d, ...o }); return d.promise },
    readCache: () => cache,
    clearCache: () => {},
    revalidateMs: 1000,
  })
}

describe('createAuthStore', () => {
  it('one call in flight is shared by every waiter', async () => {
    const calls = []
    const store = storeWith(calls)
    const a = store.load()
    const b = store.load()
    assert.equal(calls.length, 1)
    calls[0].resolve({ email: 'runner@test.local' })
    assert.deepEqual(await a, { email: 'runner@test.local' })
    assert.deepEqual(await b, { email: 'runner@test.local' })
    assert.deepEqual(store.current(), { email: 'runner@test.local' })
  })

  it('a call still running when the cache is cleared never overwrites what came after (login meanwhile)', async () => {
    const calls = []
    const store = storeWith(calls)
    const before = store.load() // started as a visitor
    store.clear() // login: the session cookie now exists
    const after = store.load()
    assert.equal(calls.length, 2)
    assert.equal(calls[0].isCurrent(), false)
    assert.equal(calls[1].isCurrent(), true)

    calls[1].resolve({ email: 'runner@test.local' })
    assert.deepEqual(await after, { email: 'runner@test.local' })
    calls[0].resolve(null) // the old, pre-login answer lands last
    assert.deepEqual(await before, { email: 'runner@test.local' }, 'the old waiter gets the new answer')
    assert.deepEqual(store.current(), { email: 'runner@test.local' })
    // and the old call did not drop the store's call in flight or start another
    assert.equal(calls.length, 2)
  })

  it('a failed call settles on what was known before', async () => {
    const calls = []
    const store = storeWith(calls, { cache: { user: { email: 'old@x.pl' }, ts: 0 } })
    const p = store.load()
    calls[0].reject(new Error('down'))
    assert.deepEqual(await p, { email: 'old@x.pl' })
  })

  it('refresh asks again despite a fresh cache and tells every mounted reader', async () => {
    const calls = []
    const store = storeWith(calls, { cache: { user: { club: null }, ts: Date.now() } })
    const seen = []
    store.subscribe(() => seen.push(store.knownUser()))
    const p = store.refresh()
    assert.equal(calls.length, 1)
    calls[0].resolve({ club: 'Wilki' })
    assert.deepEqual(await p, { club: 'Wilki' })
    assert.deepEqual(seen, [{ club: 'Wilki' }])
  })

  it('a failed refresh keeps the known user', async () => {
    const calls = []
    const store = storeWith(calls, { cache: { user: { club: 'Wilki' }, ts: Date.now() } })
    const p = store.refresh()
    calls[0].reject(new Error('down'))
    assert.deepEqual(await p, { club: 'Wilki' })
    assert.deepEqual(store.knownUser(), { club: 'Wilki' })
  })

  it('needsCheck: a fresh cache with a known user skips the call', () => {
    const fresh = createAuthStore({ fetchUser: async () => null, readCache: () => ({ user: null, ts: 1000 }), clearCache: () => {}, revalidateMs: 100, now: () => 1050 })
    assert.equal(fresh.needsCheck(), false)
    const stale = createAuthStore({ fetchUser: async () => null, readCache: () => ({ user: null, ts: 1000 }), clearCache: () => {}, revalidateMs: 100, now: () => 1200 })
    assert.equal(stale.needsCheck(), true)
    const none = createAuthStore({ fetchUser: async () => null, readCache: () => null, clearCache: () => {}, revalidateMs: 100 })
    assert.equal(none.needsCheck(), true)
  })

  // G-44 flake (V-99): a page that mounts while another component's /auth-me is in flight
  // renders „unknown” (loading). When that call lands before the page's effect runs, the cache is
  // fresh and no new call is needed, so the page must take the user from the store, not stay on
  // the null it rendered with: that null made the form ask a signed-in runner for a code.
  it('knownUser: the answer of a call that landed between a render and its effect', async () => {
    const calls = []
    let cache = null
    const store = createAuthStore({
      fetchUser: (o) => { const d = deferred(); calls.push({ ...d, ...o }); return d.promise },
      readCache: () => cache, clearCache: () => { cache = null }, revalidateMs: 1000, now: () => 10,
    })
    assert.equal(store.knownUser(), undefined, 'nothing known yet: call load()')
    const p = store.load() // the navbar's check
    assert.equal(store.current(), undefined) // the page renders now: loading
    cache = { user: { email: 'runner@test.local' }, ts: 10 } // getMe writes the cache when it answers
    calls[0].resolve({ email: 'runner@test.local' })
    await p
    // The page's effect runs now: no call is needed, and the user is the one that landed.
    assert.equal(store.needsCheck(), false)
    assert.deepEqual(store.knownUser(), { email: 'runner@test.local' })
  })

  it('knownUser: a confirmed visitor from a fresh cache is null; a stale cache is unknown', () => {
    const visitor = createAuthStore({ fetchUser: async () => null, readCache: () => ({ user: null, ts: 1000 }), clearCache: () => {}, revalidateMs: 100, now: () => 1050 })
    assert.equal(visitor.knownUser(), null)
    const stale = createAuthStore({ fetchUser: async () => null, readCache: () => ({ user: { email: 'a@b.pl' }, ts: 1000 }), clearCache: () => {}, revalidateMs: 100, now: () => 1200 })
    assert.equal(stale.knownUser(), undefined)
  })
})

describe('createAuthStore subscribe', () => {
  it('tells every subscriber about a clear, and stops after unsubscribe', () => {
    const store = storeWith([])
    let a = 0, b = 0
    const offA = store.subscribe(() => { a += 1 })
    store.subscribe(() => { b += 1 })
    store.clear()
    offA()
    store.clear()
    assert.equal(a, 1)
    assert.equal(b, 2)
  })

  it('a subscriber reloading on clear gets the session opened since (code step login)', async () => {
    const calls = []
    const store = storeWith(calls)
    const seen = []
    store.subscribe(() => { store.load().then((u) => seen.push(u)) })
    store.clear()
    assert.equal(calls.length, 1)
    calls[0].resolve({ email: 'runner@test.local' })
    await calls[0].promise
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(seen, [{ email: 'runner@test.local' }])
  })
})
