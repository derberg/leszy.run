// The consent warning at check-in. GET /events/:id/consent-pending names the participants whose
// online registration still waits for the consent ({ data: { [id]: { role } }, online }); such a
// runner is hidden from the public results. Offline (online: false) nobody is named and nothing
// is blocked. POST /participants/:id/consent-office records the paper signature at the office.

const nameOf = (p) => [p.firstName, p.lastName].filter(Boolean).join(' ')

/** [{ person, role }] of the people to check in who wait for the consent; never a withdrawn one. */
export function pendingAmong(people, consent) {
  if (!consent?.online || !consent.data) return []
  return (people || [])
    .filter(p => !p.withdrawnAt && consent.data[p.id])
    .map(p => ({ person: p, role: consent.data[p.id].role === 'minor' ? 'minor' : 'adult' }))
}

export const pendingCount = (people, consent) => pendingAmong(people, consent).length

/** The dialog's wording for one or several people. */
export function consentDialogCopy(entries) {
  const base = { title: 'Brak zgody zawodnika', skip: 'Zamelduj bez zgody', cancel: 'Anuluj' }
  if (entries.length === 1) {
    const [{ person, role }] = entries
    if (role === 'minor') {
      return {
        ...base, title: 'Brak zgody opiekuna', list: [], office: 'Podpisano w biurze',
        text: `${nameOf(person)} (dziecko): rodzic lub opiekun nie zaakceptował(a) regulaminu i informacji o danych. Bez tego dziecko nie pojawi się w publicznych wynikach. Czy rodzic lub opiekun podpisał(a) je na papierze w biurze?`,
      }
    }
    return {
      ...base, list: [], office: 'Podpisał(a) w biurze',
      text: `${nameOf(person)} nie zaakceptował(a) regulaminu i informacji o danych. Bez tego nie pojawi się w publicznych wynikach. Czy podpisał(a) je na papierze w biurze?`,
    }
  }
  const child = entries.some(e => e.role === 'minor') ? ' (za dziecko: rodzic lub opiekun)' : ''
  return {
    ...base, office: 'Podpisali w biurze',
    list: entries.map(e => ({ id: e.person.id, name: nameOf(e.person), minor: e.role === 'minor' })),
    text: `Te osoby nie zaakceptowały regulaminu i informacji o danych${child}. Bez tego nie pojawią się w publicznych wynikach. Czy podpisały je na papierze w biurze?`,
  }
}

/**
 * Marks each person signed at the office, one after another. A 409 (already accepted online or
 * signed meanwhile) is done, not a failure.
 * @returns {Promise<{ failed: string[] }>}
 */
export async function markOffice(entries, call) {
  const failed = []
  for (const { person } of entries) {
    try {
      await call(person.id)
    } catch (err) {
      if (err?.status !== 409) failed.push(`${nameOf(person)}: ${err?.message || 'błąd'}`)
    }
  }
  return { failed }
}
