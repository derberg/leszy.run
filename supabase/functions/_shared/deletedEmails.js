// Retired addresses: the one thing that survives an account deletion, so the
// promise in the delete dialog ("adres email nie zostanie zwolniony") holds.
//
// Only a SHA-256 of the normalised address is kept — the list has to answer
// "was this retired?" and nothing else, and storing the plaintext of an account
// we just erased would defeat the erasure. Table: deleted_email_hashes
// (migration 20260929190000_account_deletion_hardening.sql).

// What both login functions answer for a retired address, with code
// 'email_retired', so a form can tell this refusal apart from the others.
export const RETIRED_EMAIL_MESSAGE =
  'Ten adres e-mail należał do usuniętego konta LESZY.RUN i nie może zostać użyty ponownie. Podaj inny adres albo napisz do nas: lukasz@leszy.run.'

export function normalizeEmail(email) {
  return String(email ?? '').trim().toLowerCase()
}

export async function hashEmail(email) {
  const data = new TextEncoder().encode(normalizeEmail(email))
  const buf = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Whether the address belonged to a deleted account. Throws when the list cannot be read: „not known” is never
 * „not retired”, so each caller stops there (a function answers 500 and saves no account, order, entry or address; a job sends
 * nothing, and alerts or tries again).
 */
export async function isEmailRetired(supabaseAdmin, email) {
  const { data, error } = await supabaseAdmin
    .from('deleted_email_hashes')
    .select('email_hash')
    .eq('email_hash', await hashEmail(email))
    .maybeSingle()
  if (error) throw error
  return Boolean(data)
}

export async function retireEmail(supabaseAdmin, email) {
  return supabaseAdmin
    .from('deleted_email_hashes')
    .upsert({ email_hash: await hashEmail(email) }, { onConflict: 'email_hash' })
}
