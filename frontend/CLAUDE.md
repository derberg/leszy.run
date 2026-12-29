Results, podium or position code: read `packages/ui/CLAUDE.md` first.
This is the race timing panel only. Kalendarz, Kluby and Statystyki live in `leszy-admin/` (API `backend/src/adminServer.js`); never add them back here.

## Phone and tablet layout

Below 1024 px the panel has its own layout; from 1024 px it must stay exactly as it was.

- Switch with `useIsDesktop()` (`src/lib/useIsDesktop.js`) and render one layout, never both with one hidden by CSS. Keep state, mutations and dialogs in the page and pass them to the mobile component (`ParticipantsCards`, `RaceCardMobile`, `OverviewCards`, `LapCards`, `TeamMemberCard`, `VisionCards`), so turning a tablet mid-edit neither saves nor loses anything.
- Wide tables become cards: no page may be wider than 360 px. Main actions are at least 44 px high, button labels stay on one line, and rare or destructive actions go into `MoreMenu` (`components/ui/more-menu.jsx`) with their confirmation.
- `ui/dialog.jsx` is a bottom sheet on a phone. Put the actions in `DialogFooter`: it stays above the on-screen keyboard.
- Double taps: `installTapGuard()` (`src/lib/tapGuard.js`, once in `main.jsx`) drops one thing only: a touch tap within 500 ms and 40 px of the last one when the element under the finger was not in sight there at the last tap (the next card that moved up, a card behind a closed menu, a button of a dialog that just opened). A button that was already there was aimed at and gets its tap, however close. A mouse is never held back. It compares DOM nodes, so give rows an id `key` and two different buttons in one place different keys.
- Never refuse a tap on another runner, whatever is still being saved: two who cross the line together are both tapped. Save rows of a list with `useRowSaves()` (`src/lib/useRowSaves.js`), not with one `useMutation` and its `isPending`: saves run side by side, each disables only its own row until the list has been read again, and a failure names its runner. Stamp a time in the tap handler, before `run()`. A button that would ignore a tap is `disabled`.
- A saved row must not move under the finger: `useHeldOrder()` (`src/lib/useHeldOrder.js`) keeps the order of the list until the hand rests, the row just saved showing what was done in the place and size of its button. „Ręczna meta” (`components/RaceControl/ManualFinish.jsx`) keeps its own until the dialog closes or the search changes. Remember ids, never rows: every row and every id a save goes to is looked up in the current data, a row that is gone is dropped, and the order is forgotten when the race run or the filter changes. A remembered row would overwrite a finish of the run before „Wznów”.
- A save that closes an editor or a dialog closes only its own (`setEditingId(id => id === saved ? null : id)`): on a slow link another one may be open by then.
- An open dialog covers `ErrorBar`: show a failed action of the dialog in a `DialogError` inside it (`over` where the dialog is a list to tap, so nothing moves), and leave the dialog ready for a retry.
- Test in `e2e/mobile.spec.js`.
