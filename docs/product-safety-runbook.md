# Product safety runbook

The internal procedure required by Article 22(3) of Regulation (EU) 2023/988 (GPSR). Clubs sell
products (T-shirts, mugs) through LESZY.RUN as registration extras, so LESZY.RUN is a provider of an
online marketplace. It has been registered on the
[Safety Gate portal](https://ec.europa.eu/safety-gate/Online-Marketplace-Registration/screen/home)
since 2026-12-30. The contact point for authorities and consumers is lukasz@leszy.run.

Terms: regulamin §6a and organizer agreement §9a.

## What to do

| What arrives | Deadline | What to do |
|---|---|---|
| Order from a market surveillance authority | 2 working days (Art. 22(4)) | Stop the sale or remove the offer as ordered. Tell the authority by e-mail what was done, using its contact on the Safety Gate portal. Tell the club. |
| Safety notice from anyone | 3 working days (Art. 22(8)) | Ask the club for the producer's details and documents. If the product may be dangerous, stop the sale. Answer the sender. |
| Notice of an accident caused by a product sold here | without delay (Art. 22(12)(e)) | Tell the club and the producer. If it is a serious risk or somebody was hurt, report it in the Safety Business Gateway. |

**LESZY.RUN files its own report** in the
[Safety Business Gateway](https://webgate.ec.europa.eu/safety-business-gateway/) at once whenever it
knows that a product sold here is dangerous, whoever told it: a club, a buyer, an authority
(Art. 22(12)(d)). The club's or the producer's own report does not replace it.

## Stopping a sale

There is no operator button.

1. The club sets „Zamówienia do” of the extra to a past day and publishes the change. The form then no
   longer offers it. If the club does not act in time, the operator changes the same field in the
   database under the root CLAUDE.md rules for database writes. Check the event for unpublished
   „Dodatki” changes first: publishing them later would bring the old date back.
2. An unpaid order placed before that day can still be paid. The club cancels such orders in its
   organizer panel, or refunds the product after payment.

## Recall or safety warning (Art. 22(12)(a))

- Make sure every buyer is told directly. „Eksport dodatków” in the organizer panel lists who ordered the
  product; bulk messages there cannot be filtered by product. The club writes, or the operator does.
- A written recall notice needs the heading „Odzyskanie produktu ze względów bezpieczeństwa” and the
  contents listed in Art. 36(2).
- Publish the recall on leszy.run. There is no ready page for it: add a notice when it happens.

## A club that often offers non-compliant products (Art. 22(11))

Warn it first. If it goes on, stop the sale of all its products as above and tell it in writing that it may
not add new ones. For a gross breach, end the agreement under §13 ust. 3. Do not switch the club off
(`registration-operator` refuses that for a club with a published event): it would lose the panel it needs
for refunds and for writing to buyers.

Keep every notice, order and answer in the lukasz@leszy.run mailbox.
