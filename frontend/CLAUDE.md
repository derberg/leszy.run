Results, podium or position code: read `packages/ui/CLAUDE.md` first.
This is the race timing panel only. Kalendarz, Kluby and Statystyki live in `leszy-admin/` (API `backend/src/adminServer.js`); never add them back here.

## Phone and tablet layout

Below 1024 px the panel has its own layout; from 1024 px it must stay exactly as it was.

- Switch with `useIsDesktop()` (`src/lib/useIsDesktop.js`) and render one layout, never both with one hidden by CSS. Keep state, mutations and dialogs in the page and pass them to the mobile component (`ParticipantsCards`, `RaceCardMobile`, `OverviewCards`, `LapCards`, `TeamMemberCard`, `VisionCards`), so turning a tablet mid-edit neither saves nor loses anything.
- Wide tables become cards: no page may be wider than 360 px. Main actions are at least 44 px high, button labels stay on one line, and rare or destructive actions go into `MoreMenu` (`components/ui/more-menu.jsx`) with their confirmation.
- `ui/dialog.jsx` is a bottom sheet on a phone. Put the actions in `DialogFooter`: it stays above the on-screen keyboard.
- Double taps: `installTapGuard()` (`src/lib/tapGuard.js`, once in `main.jsx`) drops a touch tap within 500 ms and 40 px of the last one when another element is under the finger by then (the next card, a card behind a closed menu, a button of a dialog that just opened). It compares DOM nodes, so give rows an id `key` and two different buttons in one place different keys. A repeat on the same button goes through: run every write in `useTapGuard()`. Where a save makes rows move, use one guard per list, not per card, with `{ saving, queryKey }`: it then holds until the list has been read again and a moment longer, however slow the save.
- An open dialog covers `ErrorBar`: show a failed action of the dialog in a `DialogError` inside it, and leave the dialog ready for a retry.
- Test in `e2e/mobile.spec.js`.
