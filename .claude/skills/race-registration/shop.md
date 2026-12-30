# Extras shop („Sklepik”)

A race's extras (T-shirts, mugs) sold without an entry, at `/events/<slug>/sklep`, for pickup on site only.
Spec: [docs/superpowers/specs/2026-12-30-extras-shop-design.md](../../../docs/superpowers/specs/2026-12-30-extras-shop-design.md).
Scenarios: the `SH-` rows of the [scenario matrix](../../../docs/registration/scenario-matrix.md).

## Rules that must stay

- The buyer must never expect a parcel. „Tylko odbiór na miejscu” and „Nie wysyłamy zamówień.” (`shop.js`)
  stand in readable text above the first product, beside the total, in the required tick, at the top of the
  confirmation e-mail and first on the order page, unpaid and paid. There is no shipping setting.
- A buyer is no participant: no `registrations` or `participants` row, no bib, place or runner count, and no
  text of a purchase speaks of a „zgłoszenie”.
- The club is the seller. The buyer pays the club's price and nothing to LESZY.RUN
  (`noParticipantFees.test.js` reads the shop's files).
- The shop does not follow `opens_at` / `closes_at` (owner decision 2026-12-30). It needs a published event, an
  enabled club, a pickup and a product on sale („Zamówienia do” not past, that day included).

## The flag

`SHOP_FLAG` in `_shared/registration/shop.js` is `false` until the legal texts below are published. The public app has
a copy in `public/src/lib/shopFeatures.js`, because a Vercel Function cannot import from `supabase/`
(`shopFeatures.test.js` compares them): change both. `shopLiveFor(req)` (`moneyLive.js`) and `shopLiveForApi()` also
need the live money features, and turn the shop on for the local test stack (`REGISTRATION_MONEY_TEST=on`); there the
header `x-registration-money: off` closes it for one request. The flag is JavaScript only: the RPCs do not know it. Off,
it closes the shop, its link, the wizard's switch and the producer data. Orders already made still work: the
order page, payment, refunds, the jobs and the panel's list.

## Tables

- `extras`: `shop_enabled` (default false), `producer_name`, `producer_address`, `producer_email`, `eu_responsible`,
  `safety_info`. A CHECK ties the switch to a price above 0 and the three producer fields. The picture is
  checked by the section save and the publish checklist, because deleting an upload clears it.
- `orders.kind = 'shop'`: `total = extras_total > 0`, no entry total, donation or tier. `pickup_told` is the pickup last
  e-mailed to the buyer (null: they know only what they ticked); `pickup_notice_sent_at` the last „Zmiana odbioru”.
- `order_lines.kind = 'extra'` with `registration_id` null: one line per variant.
- `order_acceptances`: `service_regulamin` and `pickup_only`, whose `detail` is `{ place, hours, date }` as shown and whose
  version is `PICKUP_TEXT_VERSION` (bump it with the tick's wording). One row per kind, except `pickup_only`: a tick for a
  changed pickup is a further row. The newest (`accepted_at`) counts, the older ones stay as evidence; export, deletion and
  purge take them all.
- `shop_withdrawals`: the statements of withdrawal, below. Supabase only, service role only.

## RPCs

- `create_shop_order`: checks everything in the database and claims the stock at once. 1–20 variants, 1–10 pieces of
  each, at most 2 unpaid orders per buyer and race. The displayed total and the shown pickup are only compared
  (`price_changed:<grosze>`, `pickup_changed`). `extra_unavailable` and `extra_sold_out` carry the product and variant in the
  error's DETAIL, none for a variant of another race. `expires_at` is 24 hours, or the end of the earliest „Zamówienia do” day.
- `confirm_order` → `registration_confirm_shop` (outcome `shop_paid`). Until 5 minutes past `expires_at` the club's
  later changes do not matter; an order the expiry job got to first still needs its pieces to be in stock. Later
  the products must also still be on sale. Otherwise the whole payment goes back (`late_refund`: `unavailable`,
  `closed`, `stock`). An order whose buyer was erased, expired or still pending (the account deletion could not cancel it), is always refunded and holds no stock. As for every order, a payment of a wrong
  amount is neither confirmed nor refunded automatically: it raises `amount_mismatch` for the operator.
- `add_payment_attempt` skips the `closes_at` check for a shop order and checks its pickup (`registration_check_shop_pickup`, below). `organizer_mark_paid_offline` and
  `extend_order_window` refuse it (`shop_order`).
- `registration_shop_pickup`, `registration_check_shop_pickup`, `claim_shop_confirmations`, `claim_shop_pickup_notices`, `file_shop_withdrawal`,
  `claim_shop_withdrawal_mails`: below.
- Lock order: [pricing-vouchers-transfers.md](pricing-vouchers-transfers.md).

## Edge functions

- `create-shop-order`: the voucher's gate (`verifyBuyer`: session or e-mail code, order throttles). Its refusals are
  `SHOP_ORDER_REFUSALS`; the two about a product name it (`shopRefusalText`). When dpay refuses, the 502 names the order, which stays payable.
- `pay-order` and `cancel-my-order` have the shop's own refusal texts. `pay-order` takes a new pickup tick
  (`{ pickupOnly: true, shownPickup }`) and refuses with `pickup_changed` (and the current `pickup`) or `pickup_missing` (below).
- `order-status`: `kind: 'shop'`, `closesAt: null` (use `expiresAt`) and `shop: { items, pickup, pickupChanged, pickupRemoved, contact }`.
  `amounts.refunded` also counts a second payment given back, so the page adds up `items[].refunded`.
- `withdraw-shop-order`: „Odstąp od umowy tutaj”, below. A paid order's `order-status` also has `buyer: { name, email }` for its form.
- `my-registrations`: `purchases`, unpaid and paid, unpaid first; status `refunded` once every product came back.
- `organizer-refund`, `organizer-entry-action` (`cancel_shop_order`), `list-event-registrations` (`shopOrders`),
  `export-event-registrations`: the panel, below. `export-my-data` and `delete-my-account`: the `gdpr-data-rights` skill.

## Jobs

- `expire_orders` (every 5 minutes) gives an unpaid order's pieces back.
- `registration-jobs`: step 7 re-sends a lost confirmation (`claim_shop_confirmations`, 10 minutes after payment, never
  when everything was refunded); step 7d sends „Zmiana odbioru” (below); step 7e a lost e-mail of a
  withdrawal; `refund_emails` a lost refund e-mail, before step 7d, so many notices never hold it back.
- No payment reminder: it is for windows longer than 24 hours.

## Stock

One stock with the runners (`extra_variants.stock` / `sold`). A pending order holds its pieces, an expired or cancelled
one gives them back. A refund never puts pieces back on sale. `sold` equals the pieces on pending and paid orders;
`assertStockInvariant` in `tests/registration/helpers/shop.js` checks it.
An expired or cancelled order, a runner's too, still names its variants, so none of them can be removed (`EXTRA_ORDERED`, 409 `locked`): the
club ends the sale with „Zamówienia do” or a limit of 0.

## Refunds

The club refunds one product at a time, whole or in part, until 00:00 Warsaw on race day
(`registration_refund_cutoff`). The buyer gets one e-mail that names the product. What is left to hand out is
`handoutUnits()` (`extrasList.js`): the e-mails, the order page and the hand-out list all use it. From race day on the club
settles with the buyer directly. Goods nobody collected are not refunded automatically.

## Withdrawal: „Odstąp od umowy tutaj”

The withdrawal function of Article 11a of Directive 2011/83/EU, for paid shop orders only. The labels
(`WITHDRAW_BUTTON`, `WITHDRAW_CONFIRM`) are the law's words: do not reword them, hide the button behind ⋯ or a fold, or ask
for a reason or a tick.

- `ShopWithdrawal.jsx` stands on the paid order's page while a product is left to withdraw from, with no time limit: the 14
  days run from a pickup nobody records, so the club decides. The flag does not turn it off.
- `file_shop_withdrawal` stores the statement under the order's lock, dated by the database's `now()`. A line is withdrawn as a
  whole, for what is left of it after refunds, and is in one statement at most: a repeat gets the first one back. The
  table is append-only: the service role can only stamp the two e-mails and erase `name` and `email`.
- It moves no money and no stock. The club refunds by its own click; the e-mails and the page promise neither the money
  nor a date for it.
- Two e-mails (`shopWithdrawal.js`): the receipt to the address on the form, and the statement to the race's `contact_email`.
  Neither can lose the statement. Each has three stamps: claimed (the last try), sent (SendGrid accepted it) and failed
  (given up). Unlike a payment confirmation, one that may have arrived is sent again: a second receipt does no harm, a missing
  one breaches a duty.
  - The club's e-mail names, per product, a refund dpay has not confirmed („Zwrot … jest już w toku.”) and one accepted since the
    statement („Już zwrócono …”), read at each send, and asks only for the rest: the club must not settle twice.
  - Step 7e re-sends what was claimed 15 or more minutes ago and never accepted (no answer, a refusal for now, a crash). The job
    runs every 15 minutes, so a re-send comes 15 to 30 minutes after the last try. The first try past 6 hours after the
    statement is the last one: then `email_failed`. Nothing is claimed a day after the statement, whatever
    happened: step 2a (`giveUpOldWithdrawalMails`) then gives up, with the same alert, an e-mail neither accepted nor failed. It sends
    nothing, so it also runs when the run has no time for e-mail.
  - A 4xx other than 401, 403, 408 and 429, or a race with no contact address, is refused for good: `email_failed` at once, no re-send. A
    deleted account's address gets nothing and no alert. When `isEmailRetired` cannot read its list, the receipt waits for the next try.
  - `withdraw-shop-order` answers `receipt` for each statement: `sent` (from the sent stamp only), `retry` (it will be sent
    again) or `failed`; the page then gives the club's contact.
- A withdrawn line has `withdrawnAt`: `loadOrderView`, `list-event-registrations`, `my-registrations`. It stays on the hand-out list
  until it is refunded, marked („NIE” in the PDF, „nie wydawać: …” in the CSV), and out of the totals. It is never „left to
  collect”: no „Zmiana odbioru”, no late confirmation, and no pickup box once every line is withdrawn or refunded.

## The pickup

- The source is `registration_shop_pickup(event)`: the race office's place and hours and the race date, or null without
  a place or any hours. `pickupOf()` in `shop.js` is its twin for drafts (`shop-schema.test.js` compares them).
- A change is always e-mailed to every buyer with something left to collect; the club cannot switch it off.
  `claim_shop_pickup_notices` compares the current pickup with `pickup_told` (else the tick) and stamps it in the same
  statement: one e-mail per change, none for a change taken back, none after race day. The confirmation stamps
  `pickup_told` with the pickup it showed, or with the last known one when the club has none.
- No payment starts for a pickup the buyer did not tick. `registration_check_shop_pickup` decides: the current pickup must equal
  the tick given with this payment, else the buyer's newest stored one. `add_payment_attempt` calls it under the order's lock,
  with the settings held FOR SHARE, and stores a new tick in the transaction that opens the payment, so a refused or
  failed payment stores none. `pay-order` asks it first too, so an old page starts nothing at dpay. No pickup now: `pickup_missing`, no payment.
  The first payment of a new order finds the tick `create_shop_order` just stored and asks nothing; if the club changes the
  pickup in between, `create-shop-order` cancels the order and answers `pickup_changed` (removed: `shop_closed`).
- A payment already open at dpay when the pickup changes or is removed is honoured (decision): the buyer paid what they
  ticked, and the money is not sent back for the club's change. The confirmation names the new pickup and says „Od złożenia
  zamówienia zmieniło się miejsce lub czas odbioru.” (`pickupChanged`: the current pickup is not the newest tick), because it
  stamps `pickup_told` and so no „Zmiana odbioru” follows.
- A removed pickup sends nothing until there is a new one. Meanwhile `loadOrderView` returns the last one told with
  `pickupRemoved: true`, and the confirmation e-mail, the order page and „Moje zapisy” say „Zapytaj organizatora o miejsce i godziny odbioru.”
  instead. Never show `shop.pickup` without checking the flag.

## The club's panel

- „Dodatki” (`steps/ExtraShopFields.jsx`): „Można kupić bez zapisu”, the producer fields and „Producentem jest klub”, which
  replaces name, address and e-mail as one set. Staged after publish. A save from a client that sends none of the shop
  keys keeps the stored ones (`keepStoredShop`). „Link do sklepiku” shows once the product is published and on sale.
- Publishing with a product on needs a pickup (`shop_pickup`) and its picture (`shop_image`).
- „Zakupy bez zapisu” in Zgłoszenia (`ShopOrders.jsx`), the exports and the income line:
  [organizer-panel.md](organizer-panel.md).

## Pages

- `Sklep.jsx`, rules in `public/src/lib/shopPage.js`. A 409 shows the new price or pickup, clears the pickup tick and
  keeps the cart. Always noindex. `shopOpen()` opens the page; the race page links to it only while a piece is left
  (`shopSells()`).
- An unpaid order's page with `pickupChanged` says so, shows the new pickup and an empty tick, and „Zapłać” sends the tick; a further
  change empties it. With `pickupRemoved` there is no „Zapłać”, only the contact and „Anuluj zamówienie”. „Moje zapisy” only
  links to that page.
- `ShopOrder.jsx` (from `Zamowienie.jsx`), rules and texts in `public/src/lib/shopOrder.js`: unpaid, past the deadline, paid,
  withdrawn, refunded, expired, cancelled. Each `cancelled_reason` has its own sentence (the club's cancel is `organizer_cancelled`, as for entries). „Nie odnotowaliśmy wpłaty.” needs `order-status`'s
  `latePayment: 'none'` (`latePaymentOf` in `refundedTotals.js`). After a payment that came too late the page says it is
  going back (`returning`), or gives the club's contact when the refund was refused, has no clear answer or is no longer
  retried (`unclear`) or a read failed (`unknown`). Never write that nothing was paid: `none` means only that no
  payment is recorded.
- „Zakupy ze sklepiku” in `profil/Zapisy.jsx`: hidden when empty, and above „Moje zapisy” while an order is unpaid, because
  the shop's messages send the buyer there to pay it.
- Shared: `PickupBox.jsx` (box, details, contact), `Tick.jsx` and `OrderActions.jsx` (deadline, „Zapłać”, „Anuluj”) in
  `components/registration/`.
- E-mails: `_shared/registration/shopMail.js`. The withdrawal sentences are in `shop.js`: `SHOP_WITHDRAWAL` in the
  confirmation; on the paid order's page `SHOP_WITHDRAWAL_PAGE` above the button and `SHOP_WITHDRAWAL_MONEY` under it.

## Pending before the flag goes on

The legal texts are not written yet, and each needs the owner's explicit yes: the organizer agreement (§4b, with §2 and
§10), the regulamin (§5a), the privacy policy and the ROPA, and the buyers' part of the product safety runbook. The privacy
policy and the ROPA must name the withdrawal statements (name, e-mail, products, date), passed on to the club.

## The day after switching on (for the operator)

- The two `SHOP_FLAG` copies go live at different moments: the edge functions with the Supabase release, the public app with Vercel.
  In between the page may be open while buying answers „Sklepik jest teraz zamknięty.”, or the wizard may show the switch while the
  page is still empty. Test only once both are deployed.
- Alerts `email_failed` in the operator digest with a `shop_*` template, none of them sent again: `shop_pickup_changed` (the buyer does not
  know the new pickup), `shop_withdrawal_receipt` and `shop_withdrawal_club`. Write to that person by hand. A lost purchase
  confirmation is `confirmation_email_failed`, a lost refund e-mail `refund_email_failed`.
- `shop_withdrawal_club`: the club did not receive a buyer's statement. Pass it on at once, from `shop_withdrawals` by the
  alert's order; it is also marked in „Zakupy bez zapisu”. A race with no contact address raises this alert at the first try.
- A withdrawal from race day on is still accepted, but the panel no longer refunds: the club settles with the buyer directly.
- A refund made in the dpay panel: `backend/scripts/record-external-refund.js` with `--email` refuses a buyer with more than one paid order
  in the race (an entry and a shop order). Use `--order`, and `--line` when the order has several products.
