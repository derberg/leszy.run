// The calendar's "Obserwowane w moim klubie" filter, which `/kalendarz?club`
// switches on. The link gets shared, so it also reaches people who are logged
// out or in no club. For them an applied filter would show an empty calendar.

/**
 * @param {{ requested: boolean, authLoading: boolean, user: object|null, favoritesReady: boolean }} state
 * @returns {'off'|'pending'|'on'|'login'|'no-club'} `pending`: whose club it is, or
 *   what it follows, is not known yet; `login` and `no-club`: show every race and say why
 */
export function clubFilterStatus({ requested, authLoading, user, favoritesReady }) {
  if (!requested) return 'off'
  if (!user) return authLoading ? 'pending' : 'login'
  if (!user.club) return authLoading ? 'pending' : 'no-club'
  return favoritesReady ? 'on' : 'pending'
}
