// Addresses that can never receive mail, used by the production smoke suite
// (supabase/functions/tests, run on every release) and the public e2e tests:
// `@test.leszy.run` (no MX) and the reserved TLDs of RFC 2606 / RFC 6761.
// SendGrid tried each one, failed ("unable to get mx info") and counted it as
// a block: about 10 per release, 1 870 of November 2026's 1 881 blocks, which
// buried the few real ones. The senders skip them and answer as SendGrid would,
// so a function under test behaves exactly as it does for a real address.

const RESERVED_TLDS = ['test', 'invalid', 'example', 'localhost']

export function isUndeliverableTestAddress(address) {
  const domain = String(address ?? '').trim().toLowerCase().split('@').pop()
  if (!domain) return false
  if (domain === 'test.leszy.run') return true
  return RESERVED_TLDS.includes(domain.split('.').pop())
}
