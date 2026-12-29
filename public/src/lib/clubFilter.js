// The calendar's "Obserwowane w moim klubie" filter, which `/kalendarz?club`
// switches on. The link gets shared, so it also reaches people who are logged
// out or in no club. For them an applied filter would show an empty calendar.

/**
 * @param {{ requested: boolean, authLoading: boolean, user: object|null,
 *   clubCheck: 'idle'|'running'|'done', favoritesReady: boolean, favoritesFailed: boolean,
 *   hasClubStars: boolean }} state `clubCheck`: the session re-read that must finish before a
 *   cached user without a club is believed
 * @returns {'off'|'pending'|'on'|'empty'|'login'|'no-club'|'error'} `on` and `empty` filter
 *   (`empty`: no other clubmate stars anything); `login`, `no-club` and `error` show every
 *   race and say why
 */
export function clubFilterStatus({ requested, authLoading, user, clubCheck, favoritesReady, favoritesFailed, hasClubStars }) {
  if (!requested) return 'off'
  if (clubCheck === 'running') return 'pending'
  if (!user) return authLoading ? 'pending' : 'login'
  if (!user.club) return clubCheck === 'done' ? 'no-club' : 'pending'
  if (!favoritesReady) return 'pending'
  if (favoritesFailed) return 'error'
  return hasClubStars ? 'on' : 'empty'
}
