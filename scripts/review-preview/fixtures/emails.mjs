// Fixtures for the e-mail preview: one row per pure e-mail builder under
// supabase/functions/_shared, plus a variant row wherever the builder branches into a visibly
// different e-mail. `module` is relative to supabase/functions/_shared/, `export` the function
// name, `args` the argument list it is called with.
//
// Every value is invented (this repository is public): fake names, example.com and leszy.run
// addresses, fixed dates. Never Date.now(): the before and after sides must render the same input.

const EVENT = { name: 'Bieg Testowy po Lesie', slug: 'bieg-testowy-po-lesie', eventDate: '2027-05-15', place: 'Testowo, Polana Leśna' }
const ORGANIZER = { name: 'Klub Biegowy Testowo' }
const ORDER_URL = 'https://www.leszy.run/zamowienie/00000000-0000-4000-8000-000000000001'
const PAID_ORDER = {
  id: '00000000-0000-4000-8000-000000000001',
  entryTotal: 12000,
  total: 12000,
  paidTransactionId: 'TEST-TXN-0001',
  paidAt: '2027-04-02T09:15:00Z',
}
const LINE_ANNA = { firstName: 'Anna', lastName: 'Testowa', competition: 'Bieg na 10 km', ageGroupLabel: 'K30', startTime: '10:00' }
const LINE_JAN = { firstName: 'Jan', lastName: 'Przykładowy', competition: 'Bieg na 5 km', ageGroupLabel: 'M40', startTime: '11:00' }
const CONSENT_LINK = 'https://www.leszy.run/zgoda#TEST-TOKEN-NOT-REAL'
const ENTRIES_URL = 'https://www.leszy.run/profil/zapisy'
const DATA_INFO_URL = 'https://www.leszy.run/events/bieg-testowy-po-lesie/informacja-o-danych'
const SQUAD_URL = 'https://www.leszy.run/druzyna/00000000-0000-4000-8000-000000000002'
const TEAM = { name: 'Leśne Sarenki', competition: 'Sztafeta 4 x 5 km' }
const MEMBERS = [
  { firstName: 'Anna', lastName: 'Testowa', role: 'self', ageGroupLabel: 'K30' },
  { firstName: 'Jan', lastName: 'Przykładowy', role: 'adult', ageGroupLabel: 'M40', consentState: 'awaiting', editEmailUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie/druzyna/t1?popraw=r2' },
  { firstName: 'Ola', lastName: 'Testowa', role: 'minor', ageGroupLabel: 'D12', parentName: 'Ewa Rodzicowa', consentState: 'awaiting', editEmailUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie/druzyna/t1?popraw=r3' },
]
const SHOP_ITEMS = [
  { name: 'Koszulka 2027', variant: 'L', qty: 2, amount: 16000 },
  { name: 'Kubek', variant: 'Kubek', qty: 1, amount: 3500 },
]
const SHOP_PICKUP = {
  place: 'Testowo, Polana Leśna',
  hours: [
    { date: '2027-05-14', from: '17:00', to: '20:00', note: null },
    { date: '2027-05-15', from: '08:00', to: '09:30', note: 'namiot biura zawodów' },
  ],
  date: '2027-05-15',
}
const NOW = Date.parse('2027-04-02T10:00:00Z')

export default [
  // ---- registration/emails.js
  {
    id: 'orderConfirmationEmail/paid',
    title: 'Order confirmation — paid online',
    module: 'registration/emails.js',
    export: 'orderConfirmationEmail',
    args: [{ event: EVENT, order: PAID_ORDER, lines: [LINE_ANNA, LINE_JAN], organizer: ORGANIZER, orderUrl: ORDER_URL }],
  },
  {
    id: 'orderConfirmationEmail/awaiting-one',
    title: 'Order confirmation — one added adult has not accepted the regulamin',
    module: 'registration/emails.js',
    export: 'orderConfirmationEmail',
    args: [{ event: EVENT, order: PAID_ORDER, lines: [LINE_ANNA, { ...LINE_JAN, role: 'adult', consentState: 'awaiting', editEmailUrl: `${ORDER_URL}?popraw=r2` }], organizer: ORGANIZER, orderUrl: ORDER_URL }],
  },
  {
    id: 'orderConfirmationEmail/awaiting-several',
    title: 'Order confirmation — two people have not accepted, one address belongs to an account',
    module: 'registration/emails.js',
    export: 'orderConfirmationEmail',
    args: [{
      event: { ...EVENT, contactEmail: 'biuro@klub-testowy.example' },
      order: PAID_ORDER,
      lines: [
        LINE_ANNA,
        { ...LINE_JAN, role: 'adult', consentState: 'awaiting', editEmailUrl: `${ORDER_URL}?popraw=r2` },
        { ...LINE_JAN, firstName: 'Ewa', lastName: 'Próbna', role: 'adult', consentState: 'awaiting' },
      ],
      organizer: ORGANIZER,
      orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'orderConfirmationEmail/free',
    title: 'Order confirmation — 0 zł order (registration confirmed, no payment wording)',
    module: 'registration/emails.js',
    export: 'orderConfirmationEmail',
    args: [{ event: EVENT, order: { ...PAID_ORDER, entryTotal: 0, total: 0, paidTransactionId: null }, lines: [LINE_ANNA], organizer: ORGANIZER, orderUrl: ORDER_URL }],
  },
  {
    id: 'orderConfirmationEmail/offline',
    title: 'Order confirmation — marked paid outside the system by the organizer',
    module: 'registration/emails.js',
    export: 'orderConfirmationEmail',
    args: [{ event: EVENT, order: { ...PAID_ORDER, paidTransactionId: null, paidAt: null, paidOffline: true }, lines: [LINE_ANNA], organizer: ORGANIZER, orderUrl: ORDER_URL }],
  },
  {
    id: 'orderConfirmationEmail/transferred',
    title: 'Order confirmation — re-send with transferred lines (runner and organizer transfer)',
    module: 'registration/emails.js',
    export: 'orderConfirmationEmail',
    args: [{
      event: EVENT,
      order: PAID_ORDER,
      lines: [
        LINE_ANNA,
        { firstName: 'Piotr', lastName: 'Nowotestowy', transferred: true, transferredBy: 'runner' },
        { transferred: true, transferredBy: 'organizer' },
      ],
      organizer: ORGANIZER,
      orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'paymentReminderEmail',
    title: 'Payment reminder — order still unpaid',
    module: 'registration/emails.js',
    export: 'paymentReminderEmail',
    args: [{ event: EVENT, order: { total: 12000, expiresAt: '2027-04-05T21:59:00Z' }, payUrl: ORDER_URL }],
  },
  {
    id: 'orderExpiredEmail',
    title: 'Order expired — not paid in time',
    module: 'registration/emails.js',
    export: 'orderExpiredEmail',
    args: [{ event: EVENT, order: { total: 12000 }, eventUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie' }],
  },
  {
    id: 'paymentRefundedEmail/full',
    title: 'Automatic refund — the last places were paid first',
    module: 'registration/emails.js',
    export: 'paymentRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, amount: 12000, reason: 'full' }],
  },
  {
    id: 'paymentRefundedEmail/double',
    title: 'Automatic refund — double payment',
    module: 'registration/emails.js',
    export: 'paymentRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, amount: 12000, reason: 'double' }],
  },
  {
    id: 'organizerRefundEmail/partial',
    title: 'Organizer refund — part of the fee, entry stays (plain text only)',
    module: 'registration/emails.js',
    export: 'organizerRefundEmail',
    args: [{ event: EVENT, person: { firstName: 'Anna', lastName: 'Testowa' }, grosze: 3000, cancelled: false, organizer: ORGANIZER }],
  },
  {
    id: 'organizerRefundEmail/cancelled',
    title: 'Organizer refund — full fee, entry cancelled, package paid by somebody else',
    module: 'registration/emails.js',
    export: 'organizerRefundEmail',
    args: [{ event: EVENT, person: { firstName: 'Anna', lastName: 'Testowa' }, grosze: 12000, cancelled: true, organizer: ORGANIZER, paidByOther: true }],
  },
  {
    id: 'operatorAlertEmail',
    title: 'Operator digest — payment alerts with hints',
    module: 'registration/emails.js',
    export: 'operatorAlertEmail',
    args: [{
      alerts: [
        { kind: 'refund_unknown', orderId: PAID_ORDER.id, payload: { reason: 'organizer', txn: 'TEST-TXN-0001', grosze: 3000 }, createdAt: '2027-04-02T09:30:00Z' },
        { kind: 'refund_blocked', orderId: PAID_ORDER.id, payload: { txn: 'TEST-TXN-0001' }, createdAt: '2027-04-02T09:45:00Z' },
      ],
    }],
  },
  {
    id: 'payoutChangedAlertEmail',
    title: 'Operator alert — a payout account changed',
    module: 'registration/emails.js',
    export: 'payoutChangedAlertEmail',
    args: [{
      alerts: [
        { payload: { scope: 'club', club: 'Klub Testowy', old: 'PL61 … 2874', new: 'PL27 … 0001', panel: true, due: [{ name: EVENT.name, date: '2027-05-15' }] }, createdAt: '2027-05-16T09:30:00Z' },
        { payload: { scope: 'event', club: 'Klub Testowy', event: EVENT.name, oldMode: 'club', newMode: 'custom', old: null, new: 'PL27 … 0001', panel: false, due: [] }, createdAt: '2027-04-02T09:45:00Z' },
      ],
    }],
  },
  {
    id: 'refundsMadeEmail',
    title: 'Operator notice — refunds dpay accepted',
    module: 'registration/emails.js',
    export: 'refundsMadeEmail',
    args: [{
      alerts: [
        { orderId: PAID_ORDER.id, payload: { grosze: 6000, event: EVENT.name, club: 'Klub Testowy', source: 'organizer' }, by: 'testowy', createdAt: '2027-04-02T09:30:00Z' },
        { orderId: PAID_ORDER.id, payload: { grosze: 1500, event: EVENT.name, club: 'Klub Testowy', source: 'competition_change' }, by: null, createdAt: '2027-04-02T09:45:00Z' },
      ],
    }],
  },
  {
    id: 'freeConfirmationEmail/self',
    title: 'Free registration — one runner who registered themselves, with office hours',
    module: 'registration/emails.js',
    export: 'freeConfirmationEmail',
    args: [{
      event: { ...EVENT, officePlace: 'Szkoła Podstawowa w Testowie', url: 'https://www.leszy.run/events/bieg-testowy-po-lesie' },
      people: [{ role: 'self', ...LINE_ANNA }],
      payerFirstName: 'Anna',
      officeHours: [{ starts_at: '2027-05-15T06:00:00Z', ends_at: '2027-05-15T07:30:00Z', note: 'odbiór pakietów' }],
    }],
  },
  {
    id: 'freeConfirmationEmail/group',
    title: 'Free registration — group with an added adult and a child',
    module: 'registration/emails.js',
    export: 'freeConfirmationEmail',
    args: [{
      event: { ...EVENT, url: 'https://www.leszy.run/events/bieg-testowy-po-lesie' },
      people: [
        { role: 'self', ...LINE_ANNA },
        { role: 'adult', ...LINE_JAN, consentState: 'awaiting', editEmailUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie/zapisano?popraw=r2' },
        { role: 'minor', firstName: 'Ola', lastName: 'Testowa', competition: 'Bieg dzieci 400 m', ageGroupLabel: 'D8', startTime: '09:00' },
      ],
      payerFirstName: 'Anna',
    }],
  },
  {
    id: 'freeConfirmationEmail/other',
    title: 'Free registration — one other person, the payer does not run',
    module: 'registration/emails.js',
    export: 'freeConfirmationEmail',
    args: [{
      event: { ...EVENT, url: 'https://www.leszy.run/events/bieg-testowy-po-lesie' },
      people: [{ role: 'adult', ...LINE_JAN, consentState: 'awaiting', editEmailUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie/zapisano?popraw=r2' }],
      payerFirstName: 'Anna',
    }],
  },
  {
    id: 'consentRequestEmail/adult',
    title: 'Consent request — adult registered by somebody else',
    module: 'registration/emails.js',
    export: 'consentRequestEmail',
    args: [{ event: EVENT, person: { firstName: 'Jan' }, registeredBy: 'Anna Testowa', competition: { name: 'Bieg na 5 km', startTime: '11:00' }, link: CONSENT_LINK, entriesUrl: ENTRIES_URL, dataInfoUrl: DATA_INFO_URL }],
  },
  {
    id: 'consentRequestEmail/reminder-team-details',
    title: 'Consent request — reminder to a team member who owes details',
    module: 'registration/emails.js',
    export: 'consentRequestEmail',
    args: [{ event: EVENT, person: { firstName: 'Jan' }, registeredBy: 'Anna Testowa', competition: { name: TEAM.competition, startTime: '10:00' }, link: CONSENT_LINK, entriesUrl: ENTRIES_URL, dataInfoUrl: DATA_INFO_URL, reminder: true, team: { name: TEAM.name }, detailsOwed: true }],
  },
  {
    id: 'consentRequestEmail/guardian',
    title: "Consent request — to a child's parent named by the captain",
    module: 'registration/emails.js',
    export: 'consentRequestEmail',
    args: [{ event: EVENT, person: { firstName: 'Ola' }, registeredBy: 'Anna Testowa', competition: { name: TEAM.competition, startTime: '10:00' }, link: CONSENT_LINK, entriesUrl: ENTRIES_URL, dataInfoUrl: DATA_INFO_URL, team: { name: TEAM.name }, guardian: { name: 'Ewa Rodzicowa' } }],
  },
  {
    id: 'teamConfirmationEmail/paid',
    title: 'Team confirmation — paid fee (also the payment confirmation)',
    module: 'registration/emails.js',
    export: 'teamConfirmationEmail',
    args: [{ event: EVENT, team: TEAM, members: MEMBERS, link: SQUAD_URL, paid: { order: PAID_ORDER, organizer: ORGANIZER, orderUrl: ORDER_URL } }],
  },
  {
    id: 'teamConfirmationEmail/free',
    title: 'Team confirmation — free team',
    module: 'registration/emails.js',
    export: 'teamConfirmationEmail',
    args: [{ event: EVENT, team: TEAM, members: MEMBERS.slice(0, 2), link: SQUAD_URL }],
  },
  {
    id: 'squadRemovedEmail/adult',
    title: 'Squad change — adult swapped out of a team',
    module: 'registration/emails.js',
    export: 'squadRemovedEmail',
    args: [{ event: EVENT, team: TEAM, firstName: 'Jan' }],
  },
  {
    id: 'squadRemovedEmail/child',
    title: "Squad change — child swapped out, to the child's parent",
    module: 'registration/emails.js',
    export: 'squadRemovedEmail',
    args: [{ event: EVENT, team: TEAM, firstName: 'Ola', child: true }],
  },
  {
    id: 'squadChangedEmail',
    title: 'Squad change — to the captain after a swap',
    module: 'registration/emails.js',
    export: 'squadChangedEmail',
    args: [{ event: EVENT, team: TEAM, members: MEMBERS, link: SQUAD_URL, removedName: 'Piotr', addedName: 'Jan', consentAsked: 'Jan' }],
  },
  {
    id: 'surchargeEmail',
    title: 'Competition change — surcharge request',
    module: 'registration/emails.js',
    export: 'surchargeEmail',
    args: [{ eventName: EVENT.name, from: 'Bieg na 5 km', to: 'Bieg na 10 km', grosze: 4000, url: ORDER_URL, expiresAt: '2027-04-09T21:59:00Z' }],
  },
  {
    id: 'surchargeEmail/reminder',
    title: 'Competition change — surcharge reminder',
    module: 'registration/emails.js',
    export: 'surchargeEmail',
    args: [{ eventName: EVENT.name, from: 'Bieg na 5 km', to: 'Bieg na 10 km', grosze: 4000, url: ORDER_URL, expiresAt: '2027-04-09T21:59:00Z', reminder: true }],
  },
  {
    id: 'competitionChangedEmail',
    title: 'Competition change — moved, no money',
    module: 'registration/emails.js',
    export: 'competitionChangedEmail',
    args: [{ eventName: EVENT.name, from: 'Bieg na 5 km', to: 'Bieg na 10 km' }],
  },
  {
    id: 'competitionChangedEmail/refund',
    title: 'Competition change — cheaper move, difference refunded',
    module: 'registration/emails.js',
    export: 'competitionChangedEmail',
    args: [{ eventName: EVENT.name, from: 'Bieg na 10 km', to: 'Bieg na 5 km', refundGrosze: 4000 }],
  },
  {
    id: 'surchargeExpiredEmail',
    title: 'Competition change — surcharge expired',
    module: 'registration/emails.js',
    export: 'surchargeExpiredEmail',
    args: [{ eventName: EVENT.name, from: 'Bieg na 5 km' }],
  },
  {
    id: 'surchargeRefundedEmail/full',
    title: 'Competition change — late surcharge refunded, target full',
    module: 'registration/emails.js',
    export: 'surchargeRefundedEmail',
    args: [{ eventName: EVENT.name, from: 'Bieg na 5 km', to: 'Bieg na 10 km', grosze: 4000, reason: 'full' }],
  },
  {
    id: 'surchargeRefundedEmail/entry-changed',
    title: 'Competition change — late surcharge refunded, entry changed meanwhile',
    module: 'registration/emails.js',
    export: 'surchargeRefundedEmail',
    args: [{ eventName: EVENT.name, from: 'Bieg na 5 km', to: 'Bieg na 10 km', grosze: 4000, reason: 'entry_changed' }],
  },
  {
    id: 'runnerChangeClubEmail/change',
    title: 'To the club — runner changed competition (surcharge requested)',
    module: 'registration/emails.js',
    export: 'runnerChangeClubEmail',
    args: [{ eventName: EVENT.name, person: 'Anna Testowa', url: 'https://www.leszy.run/klub/klub-testowo/wydarzenia', change: { from: 'Bieg na 5 km', to: 'Bieg na 10 km', outcome: 'surcharge', grosze: 4000 } }],
  },
  {
    id: 'runnerChangeClubEmail/data',
    title: 'To the club — runner edited their data',
    module: 'registration/emails.js',
    export: 'runnerChangeClubEmail',
    args: [{ eventName: EVENT.name, person: 'Anna Testowa', url: 'https://www.leszy.run/klub/klub-testowo/wydarzenia', fields: ['phone', 'city', 'icePhone'] }],
  },

  // ---- registration/transferEmails.js
  {
    id: 'transferInviteEmail',
    title: 'Package transfer — invite to the recipient',
    module: 'registration/transferEmails.js',
    export: 'transferInviteEmail',
    args: [{ event: EVENT, senderFirstName: 'Anna', competition: { name: 'Bieg na 10 km', startTime: '10:00' }, link: 'https://www.leszy.run/przekazanie#TEST-TOKEN-NOT-REAL', until: '2027-05-14' }],
  },
  {
    id: 'transferAcceptedEmail',
    title: 'Package transfer — to the sender, package taken',
    module: 'registration/transferEmails.js',
    export: 'transferAcceptedEmail',
    args: [{ event: EVENT, senderFirstName: 'Anna', recipient: { firstName: 'Piotr', lastName: 'Nowotestowy' } }],
  },
  {
    id: 'transferCancelledEmail/named',
    title: 'Package transfer — invite withdrawn by the sender',
    module: 'registration/transferEmails.js',
    export: 'transferCancelledEmail',
    args: [{ event: EVENT, senderFirstName: 'Anna' }],
  },
  {
    id: 'transferCancelledEmail/nameless',
    title: 'Package transfer — invite withdrawn, sender deleted the account (names nobody)',
    module: 'registration/transferEmails.js',
    export: 'transferCancelledEmail',
    args: [{ event: EVENT }],
  },
  {
    id: 'transferConfirmationEmail',
    title: 'Package transfer — recipient is on the list',
    module: 'registration/transferEmails.js',
    export: 'transferConfirmationEmail',
    args: [{ event: { ...EVENT, url: 'https://www.leszy.run/events/bieg-testowy-po-lesie' }, person: { firstName: 'Piotr', ageGroupLabel: 'M30' }, competition: { name: 'Bieg na 10 km', startTime: '10:00' } }],
  },
  {
    id: 'transferByOrganizerEmail',
    title: 'Package transfer — to the old holder after an organizer transfer',
    module: 'registration/transferEmails.js',
    export: 'transferByOrganizerEmail',
    args: [{ event: EVENT, holderFirstName: 'Anna', organizer: { name: ORGANIZER.name, contactEmail: 'zawody@example.com' } }],
  },

  // ---- registration/giftVoucherMail.js
  {
    id: 'giftVoucherIssuedEmail',
    title: 'Gift voucher — issued after payment, to the buyer',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherIssuedEmail',
    args: [{
      event: EVENT,
      order: PAID_ORDER,
      voucher: {
        code: 'BGT-7Q4M-X2PA', competition: 'Bieg na 10 km', validUntil: '2027-05-02T22:00:00Z',
        occasion: 'urodziny', dedication: 'Sto lat! Do zobaczenia na mecie.', from: 'Ewa i Jan',
      },
      organizer: ORGANIZER,
      orderUrl: ORDER_URL,
      voucherUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie?kod=BGT-7Q4M-X2PA&k=0d6f1c3e-7a2b-4c1d-9e8f-123456789abc',
      eventUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie',
    }],
  },
  {
    id: 'giftVoucherIssuedEmail/kids',
    title: 'Gift voucher — issued for a kids competition (the how-to also fits a guardian signing up a child)',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherIssuedEmail',
    args: [{
      event: EVENT,
      order: PAID_ORDER,
      voucher: {
        code: 'BGT-3KDZ-H7RW', competition: 'Bieg dzieci 1 km', isKids: true, validUntil: '2027-05-02T22:00:00Z',
        occasion: 'urodziny', dedication: 'Sto lat! Biegnij jak wiatr.', from: 'Babcia i dziadek',
      },
      organizer: ORGANIZER,
      orderUrl: ORDER_URL,
      voucherUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie?kod=BGT-3KDZ-H7RW&k=5a1b2c3d-4e5f-4a6b-8c7d-0123456789ab',
      eventUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie',
    }],
  },
  {
    id: 'giftVoucherReminderEmail',
    title: 'Gift voucher — reminder 2 days before it expires',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherReminderEmail',
    args: [{
      event: EVENT,
      voucher: { code: 'BGT-7Q4M-X2PA', competition: 'Bieg na 10 km', validUntil: '2027-05-02T22:00:00Z' },
      daysLeft: 2,
      voucherUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie?kod=BGT-7Q4M-X2PA&k=0d6f1c3e-7a2b-4c1d-9e8f-123456789abc',
      eventUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie',
    }],
  },
  {
    id: 'giftVoucherReminderEmail/kids',
    title: 'Gift voucher — reminder 7 days before it expires, kids competition',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherReminderEmail',
    args: [{
      event: EVENT,
      voucher: { code: 'BGT-3KDZ-H7RW', competition: 'Bieg dzieci 1 km', isKids: true, validUntil: '2027-05-02T22:00:00Z' },
      daysLeft: 7,
      voucherUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie?kod=BGT-3KDZ-H7RW&k=5a1b2c3d-4e5f-4a6b-8c7d-0123456789ab',
      eventUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie',
    }],
  },
  {
    id: 'giftVoucherReminderEmail/organizer',
    title: 'Gift voucher — the organizer\'s reminder („Wyślij przypomnienie”), from the club',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherReminderEmail',
    args: [{
      event: EVENT,
      voucher: { code: 'BGT-7Q4M-X2PA', competition: 'Bieg na 10 km', validUntil: '2027-05-02T22:00:00Z' },
      daysLeft: null,
      organizer: ORGANIZER,
      replyTo: 'zapisy@klub-testowy.example',
      voucherUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie?kod=BGT-7Q4M-X2PA&k=0d6f1c3e-7a2b-4c1d-9e8f-123456789abc',
      eventUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie',
    }],
  },
  {
    id: 'giftVoucherReminderEmail/organizer-no-reply-to',
    title: 'Gift voucher — the organizer\'s reminder when the event has no contact address (no reply-to)',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherReminderEmail',
    args: [{
      event: EVENT,
      voucher: { code: 'BGT-7Q4M-X2PA', competition: 'Bieg na 10 km', validUntil: '2027-05-02T22:00:00Z' },
      daysLeft: null,
      organizer: ORGANIZER,
      voucherUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie?kod=BGT-7Q4M-X2PA&k=0d6f1c3e-7a2b-4c1d-9e8f-123456789abc',
      eventUrl: 'https://www.leszy.run/events/bieg-testowy-po-lesie',
    }],
  },
  {
    id: 'giftVoucherRefundedEmail/full',
    title: 'Gift voucher — late payment refunded, the competition was full',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, amount: 12000, reason: 'full' }],
  },
  {
    id: 'giftVoucherRefundedEmail/closed',
    title: 'Gift voucher — late payment refunded, later than 7 days before the close',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, amount: 12000, reason: 'closed' }],
  },
  {
    id: 'giftVoucherRefundedEmail/close_moved',
    title: 'Gift voucher — late payment refunded, the organizer moved the close before the accepted validity',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, amount: 12000, reason: 'close_moved' }],
  },
  {
    id: 'giftVoucherRefundedEmail/organizer',
    title: 'Gift voucher — refunded by the organizer',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, amount: 12000, reason: 'organizer' }],
  },
  {
    id: 'giftVoucherRefundedEmail/organizer-own-entry',
    title: 'Gift voucher — refunded by the organizer, the buyer\'s own entry cancelled (one e-mail)',
    module: 'registration/giftVoucherMail.js',
    export: 'giftVoucherRefundedEmail',
    args: [{
      event: EVENT, order: { id: PAID_ORDER.id }, amount: 12000, reason: 'organizer',
      cancelledEntry: { competition: 'Bieg 9 km', person: { firstName: 'Ola', lastName: 'Przykładowa' } },
    }],
  },
  {
    id: 'giftEntryCancelledEmail',
    title: 'Gift voucher — the runner told a voucher refund cancelled their entry',
    module: 'registration/giftVoucherMail.js',
    export: 'giftEntryCancelledEmail',
    args: [{ event: EVENT, person: { firstName: 'Ola', lastName: 'Przykładowa' }, organizer: ORGANIZER, contactEmail: 'zapisy@klub.example' }],
  },
  {
    id: 'giftEntryCancelledEmail/guardian',
    title: 'Gift voucher — a child\'s entry cancelled by a voucher refund, to the guardian (the child has no address)',
    module: 'registration/giftVoucherMail.js',
    export: 'giftEntryCancelledEmail',
    args: [{ event: EVENT, person: { firstName: 'Zosia', lastName: 'Przykładowa' }, organizer: ORGANIZER, contactEmail: 'zapisy@klub.example' }],
  },

  // ---- registration/shopMail.js
  {
    id: 'shopConfirmationEmail',
    title: 'Extras shop — paid order, pickup on site only',
    module: 'registration/shopMail.js',
    export: 'shopConfirmationEmail',
    args: [{
      event: EVENT, club: ORGANIZER, items: SHOP_ITEMS, total: 19500, pickup: SHOP_PICKUP,
      contact: { email: 'zapisy@klub-testowy.example', phone: '500 000 000' }, orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'shopConfirmationEmail/no-contact',
    title: 'Extras shop — paid order of an event with no contact details',
    module: 'registration/shopMail.js',
    export: 'shopConfirmationEmail',
    args: [{
      event: EVENT, club: ORGANIZER, items: SHOP_ITEMS.slice(0, 1), total: 16000, pickup: SHOP_PICKUP,
      contact: { email: null, phone: null }, orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'shopConfirmationEmail/pickup-changed',
    title: 'Extras shop — paid while the club changed the pickup: the confirmation says so',
    module: 'registration/shopMail.js',
    export: 'shopConfirmationEmail',
    args: [{
      event: EVENT, club: ORGANIZER, items: SHOP_ITEMS, total: 19500, pickup: SHOP_PICKUP, pickupChanged: true,
      contact: { email: 'zapisy@klub-testowy.example', phone: '500 000 000' }, orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'shopConfirmationEmail/after-refunds',
    title: 'Extras shop — a lost confirmation sent after one product and one piece were refunded',
    module: 'registration/shopMail.js',
    export: 'shopConfirmationEmail',
    args: [{
      event: EVENT, club: ORGANIZER, total: 19500, pickup: SHOP_PICKUP,
      items: [{ ...SHOP_ITEMS[0], refunded: 8000 }, { ...SHOP_ITEMS[1], refunded: SHOP_ITEMS[1].amount }],
      contact: { email: 'zapisy@klub-testowy.example', phone: '500 000 000' }, orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'shopPickupChangedEmail',
    title: 'Extras shop — the club changed the pickup place, hours and the race date after the purchase',
    module: 'registration/shopMail.js',
    export: 'shopPickupChangedEmail',
    args: [{
      event: EVENT, before: SHOP_PICKUP,
      after: { place: 'Testowo, hala sportowa, ul. Szkolna 1', hours: [{ date: '2027-05-21', from: '16:00', to: '19:00', note: null }], date: '2027-05-22' },
      contact: { email: 'zapisy@klub-testowy.example', phone: '500 000 000' }, orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'shopOrganizerRefundEmail/full',
    title: 'Extras shop — the club refunded a product in full',
    module: 'registration/shopMail.js',
    export: 'shopOrganizerRefundEmail',
    args: [{ event: EVENT, item: { ...SHOP_ITEMS[0], refunded: SHOP_ITEMS[0].amount }, grosze: SHOP_ITEMS[0].amount, organizer: ORGANIZER, orderUrl: ORDER_URL }],
  },
  {
    id: 'shopOrganizerRefundEmail/part',
    title: 'Extras shop — the club refunded one of two pieces',
    module: 'registration/shopMail.js',
    export: 'shopOrganizerRefundEmail',
    args: [{ event: EVENT, item: { ...SHOP_ITEMS[0], refunded: 8000 }, grosze: 8000, organizer: ORGANIZER, orderUrl: ORDER_URL }],
  },
  {
    id: 'shopOrganizerRefundEmail/part-again',
    title: 'Extras shop — a second part refund, with the total given back',
    module: 'registration/shopMail.js',
    export: 'shopOrganizerRefundEmail',
    args: [{ event: EVENT, item: { ...SHOP_ITEMS[0], refunded: 8000 }, grosze: 5000, organizer: ORGANIZER, orderUrl: ORDER_URL }],
  },
  {
    id: 'shopRefundedEmail/stock',
    title: 'Extras shop — payment refunded, sold out before a late payment',
    module: 'registration/shopMail.js',
    export: 'shopRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, amount: 19500, reason: 'stock' }],
  },
  {
    id: 'shopRefundedEmail/closed',
    title: 'Extras shop — payment refunded, a late payment after „Zamówienia do”',
    module: 'registration/shopMail.js',
    export: 'shopRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, amount: 19500, reason: 'closed' }],
  },
  {
    id: 'shopRefundedEmail/unavailable',
    title: 'Extras shop — payment refunded, the shop no longer sells the products',
    module: 'registration/shopMail.js',
    export: 'shopRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, amount: 19500, reason: 'unavailable' }],
  },
  {
    id: 'shopRefundedEmail/cancelled',
    title: 'Extras shop — payment refunded, the order was cancelled',
    module: 'registration/shopMail.js',
    export: 'shopRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, amount: 19500, reason: 'cancelled' }],
  },
  {
    id: 'shopRefundedEmail/double',
    title: 'Extras shop — payment refunded, the order was already paid',
    module: 'registration/shopMail.js',
    export: 'shopRefundedEmail',
    args: [{ event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, amount: 19500, reason: 'double' }],
  },
  {
    id: 'shopWithdrawalReceiptEmail',
    title: 'Extras shop — the receipt of a withdrawal, to the buyer',
    module: 'registration/shopMail.js',
    export: 'shopWithdrawalReceiptEmail',
    args: [{
      event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, withdrawnAt: '2027-05-10T09:15:00Z',
      buyer: { name: 'Anna Testowa', email: 'anna@example.com' }, club: ORGANIZER,
      contact: { email: 'zapisy@klub-testowy.example', phone: '500 000 000' }, orderUrl: ORDER_URL,
    }],
  },
  {
    id: 'shopWithdrawalClubEmail',
    title: 'Extras shop — a withdrawal, to the club, before race day',
    module: 'registration/shopMail.js',
    export: 'shopWithdrawalClubEmail',
    args: [{
      event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, withdrawnAt: '2027-05-10T09:15:00Z',
      buyer: { name: 'Anna Testowa', email: 'anna@example.com' }, refundUntil: '2027-05-14',
      panelUrl: 'https://www.leszy.run/klub/klub-testowy/wydarzenia/00000000-0000-4000-8000-000000000001/zgloszenia',
    }],
  },
  {
    id: 'shopWithdrawalClubEmail/refund-in-flight',
    title: 'Extras shop — a withdrawal, to the club, with a refund of a product already in flight',
    module: 'registration/shopMail.js',
    export: 'shopWithdrawalClubEmail',
    args: [{
      event: EVENT, order: { id: PAID_ORDER.id }, withdrawnAt: '2027-05-10T09:15:00Z',
      items: SHOP_ITEMS.map((item, i) => (i === 0 ? { ...item, inFlight: item.amount } : item)),
      buyer: { name: 'Anna Testowa', email: 'anna@example.com' }, refundUntil: '2027-05-14',
      panelUrl: 'https://www.leszy.run/klub/klub-testowy/wydarzenia/00000000-0000-4000-8000-000000000001/zgloszenia',
    }],
  },
  {
    id: 'shopWithdrawalClubEmail/race-day',
    title: 'Extras shop — a withdrawal, to the club, from race day on, of a deleted account',
    module: 'registration/shopMail.js',
    export: 'shopWithdrawalClubEmail',
    args: [{
      event: EVENT, order: { id: PAID_ORDER.id }, items: SHOP_ITEMS, withdrawnAt: '2027-05-10T09:15:00Z',
      buyer: { name: null, email: null }, refundUntil: null,
      panelUrl: 'https://www.leszy.run/klub/klub-testowy/wydarzenia/00000000-0000-4000-8000-000000000001/zgloszenia',
    }],
  },

  // ---- registration/agreementNotices.js
  {
    id: 'agreementNoticeEmail',
    title: 'Organizer agreement updated — notice to club owners and admins',
    module: 'registration/agreementNotices.js',
    export: 'agreementNoticeEmail',
    args: [{
      clubName: ORGANIZER.name,
      version: '2027-01-v1',
      changes: ['Doprecyzowano termin wypłaty środków.', 'Dodano opis zwrotów przy zmianie konkurencji.'],
      url: 'https://www.leszy.run/klub/klub-testowo/wydarzenia/umowa',
    }],
  },

  // ---- weeklyDigest.js
  {
    id: 'digestEmail',
    title: 'Weekly digest of watched races',
    module: 'weeklyDigest.js',
    export: 'digestEmail',
    args: [{
      username: 'anna_testowa',
      items: [
        { type: 'registration_opened', calendar_events: { name: EVENT.name, date: EVENT.eventDate } },
        { type: 'deadline_soon', calendar_events: { name: 'Nocny Bieg Testowy', date: '2027-05-22' } },
      ],
      siteUrl: 'https://www.leszy.run',
      unsubscribeUrl: 'https://www.leszy.run/wypisz-podsumowanie?u=00000000-0000-4000-8000-000000000001&t=TEST-TOKEN-NOT-REAL',
    }],
  },
  // ---- registration/watchdog.js
  {
    id: 'watchdogAlertEmail',
    title: 'Watchdog — registration jobs stopped (operator)',
    module: 'registration/watchdog.js',
    export: 'watchdogAlertEmail',
    args: [{
      jobs: [
        { job: 'registration-jobs', intervalSeconds: 900, lastOkAt: '2027-04-02T08:00:00Z', ageMinutes: 120 },
        { job: 'registration-watchdog', intervalSeconds: 3600, lastOkAt: '2027-04-02T05:00:00Z', ageMinutes: 300 },
      ],
      now: NOW,
    }],
  },
  {
    id: 'watchdogRecoveryEmail',
    title: 'Watchdog — registration jobs running again (operator)',
    module: 'registration/watchdog.js',
    export: 'watchdogRecoveryEmail',
    args: [{ jobs: [{ job: 'registration-jobs', lastOkAt: '2027-04-02T09:45:00Z' }], now: NOW }],
  },
  {
    id: 'watchdogErrorEmail',
    title: 'Watchdog — the watchdog itself failing (operator)',
    module: 'registration/watchdog.js',
    export: 'watchdogErrorEmail',
    args: [{ kind: 'heartbeats_unreadable', message: 'connection refused', now: NOW }],
  },

  // ---- requestCode.js
  {
    id: 'loginCodeEmail/link',
    title: 'Login code — with the one-click link',
    module: 'requestCode.js',
    export: 'loginCodeEmail',
    args: ['123456', 'https://www.leszy.run/login?email=anna%40example.com&code=123456'],
  },
  {
    id: 'loginCodeEmail/code-only',
    title: 'Login code — code only (consent page waits for it)',
    module: 'requestCode.js',
    export: 'loginCodeEmail',
    args: ['123456', null],
  },

  // ---- registration/organizerMessageHtml.js
  {
    id: 'renderOrganizerMessage',
    title: 'Organizer message to runners — text, link and an image',
    module: 'registration/organizerMessageHtml.js',
    export: 'renderOrganizerMessage',
    note: 'The subject is typed by the club, so this builder returns none.',
    args: [{
      body: 'Dzień dobry,\n\nprzypominamy o starcie w sobotę o 10:00.\nMapa dojazdu: https://www.leszy.run/events/bieg-testowy-po-lesie\n\n[obraz: trasa.jpg]\n\nDo zobaczenia na trasie!',
      images: [{ name: 'trasa.jpg', url: 'https://example.com/trasa.jpg', width: 1200, height: 800 }],
      clubName: ORGANIZER.name,
      eventName: EVENT.name,
    }],
  },
]

/** Exports named like a builder (`*Email`) that are not one, so the coverage check can tell. */
export const NOT_BUILDERS = [
  { name: 'isLoginEmail', reason: 'validates an address' },
  { name: 'clubContactEmail', reason: 'validates a club form field' },
  { name: 'normalizeEmail', reason: 'lower-cases an address' },
  { name: 'hashEmail', reason: 'hashes an address' },
  { name: 'retireEmail', reason: 'database write' },
  { name: 'sendEmail', reason: 'sends mail' },
  { name: 'sendBulkEmail', reason: 'sends mail' },
  { name: 'isValidEmail', reason: 'validates an address' },
  { name: 'suggestEmail', reason: 'suggests a typo fix' },
  { name: 'claimTransferEmail', reason: 'database claim' },
  { name: 'sendTransferEmail', reason: 'sends mail' },
  { name: 'sendAcceptedTransferEmail', reason: 'sends mail' },
  { name: 'canEditConsentEmail', reason: 'decides whether an address may be corrected' },
  { name: 'sendSurchargeEmail', reason: 'reads the database and sends surchargeEmail' },
]
