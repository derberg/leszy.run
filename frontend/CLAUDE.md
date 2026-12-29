Results, podium or position code: read `packages/ui/CLAUDE.md` first.
This is the race timing panel only. Kalendarz, Kluby and Statystyki live in `leszy-admin/` (API `backend/src/adminServer.js`); never add them back here.

## Phone and tablet layout

Below 1024 px the panel has its own layout; from 1024 px it must stay exactly as it was.

- Switch with `useIsDesktop()` (`src/lib/useIsDesktop.js`) and render one layout, never both with one hidden by CSS. Keep state, mutations and dialogs in the page and pass them to the mobile component (`ParticipantsCards`, `RaceCardMobile`, `OverviewCards`, `LapCards`, `TeamMemberCard`, `VisionCards`), so turning a tablet mid-edit neither saves nor loses anything.
- Wide tables become cards: no page may be wider than 360 px. Main actions are at least 44 px high, button labels stay on one line, and rare or destructive actions go into `MoreMenu` (`components/ui/more-menu.jsx`) with their confirmation.
- `ui/dialog.jsx` is a bottom sheet on a phone. Put the actions in `DialogFooter`: it stays above the on-screen keyboard.
- Wrap one-tap race actions (start, META, check-in) in `useTapGuard()`: after the first tap the list moves and the second lands on another runner.
- Test in `e2e/mobile.spec.js`.
