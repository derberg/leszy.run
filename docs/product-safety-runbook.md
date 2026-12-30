# Product safety runbook

The internal procedure required by Article 22(3) of Regulation (EU) 2023/988 (GPSR). Clubs sell
products (T-shirts, mugs) through LESZY.RUN as registration extras, so LESZY.RUN is a provider of an
online marketplace. It has been registered on the
[Safety Gate portal](https://ec.europa.eu/safety-gate/Online-Marketplace-Registration/screen/home)
since 2026-12-30. The contact point for authorities and consumers is lukasz@leszy.run.

Terms: regulamin §6a and organizer agreement §9a.

| What arrives | Deadline | What to do |
|---|---|---|
| Order from a market surveillance authority | 2 working days (Art. 22(4)) | Stop the sale or remove the offer as ordered. Tell the authority by e-mail what was done, using its contact on the Safety Gate portal. Tell the club. |
| Safety notice from anyone | 3 working days (Art. 22(8)) | Ask the club for the producer's details and documents. If the product may be dangerous, stop the sale. Answer the sender. |
| Club reports a dangerous product | at once | Stop the sale. The club, as seller or producer, reports it in the [Safety Business Gateway](https://webgate.ec.europa.eu/safety-business-gateway/) and prepares the recall notice. Help it reach everyone who bought the product (Art. 22(12)). |
| LESZY.RUN itself learns that a product sold here is dangerous, or of an accident | at once | Stop the sale, tell the club, and report through the Safety Business Gateway (Art. 22(12)). |

When a product is recalled, or buyers need a safety warning, LESZY.RUN also (Art. 22(12)(a)):

- makes sure every buyer is told directly. The buyers are the paid orders that hold the product; the
  club writes to them from its organizer panel, or the operator does it by e-mail;
- publishes the recall on leszy.run. There is no ready page for it: add a notice when it happens.

A club that often offers non-compliant products is warned first and then has its registrations switched
off (Art. 22(11)): use the `registration-operator` skill.

Stopping a sale: there is no operator button. The club sets „Zamówienia do” of the extra to a past day
and publishes the change; the form then no longer offers it. If the club does not act in time, the
operator changes the same field in the database under the root CLAUDE.md rules for database writes.

Keep every notice, order and answer in the lukasz@leszy.run mailbox.
