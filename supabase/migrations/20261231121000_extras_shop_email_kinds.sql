-- Extras shop („Sklepik”), task 4: the kinds of the e-mails to a shop buyer in email_delivery_events.
-- No row of them is stored yet: a row needs a registration, a shop order has none, and sendgrid-events
-- drops SendGrid's reports of mail that names none (as for a gift voucher's buyer).
-- 'shop_confirmation' is „Odbiór na miejscu — <bieg>” (shopMail.js), 'shop_pickup_changed' the notice
-- that the pickup changed, „Zmiana odbioru — <bieg>” (registration-jobs).
-- The list equals KINDS in supabase/functions/_shared/emailTags.js (tests/registration/unit/emailDeliveryKinds.test.js).
-- Supabase-only table: no Drizzle migration.

ALTER TABLE public.email_delivery_events DROP CONSTRAINT email_delivery_events_kind_check;
ALTER TABLE public.email_delivery_events ADD CONSTRAINT email_delivery_events_kind_check CHECK (kind IN (
  'order_confirmation', 'free_confirmation', 'payment_reminder', 'order_expired',
  'surcharge_request', 'surcharge_expired', 'surcharge_refunded', 'surcharge_confirmation',
  'competition_changed', 'refund', 'auto_refund', 'consent_request', 'transfer_invite',
  'transfer_cancelled', 'transfer_accepted', 'transfer_confirmation', 'transfer_holder',
  'team_swap', 'organizer_message', 'change_notice',
  'voucher_confirmation', 'voucher_reminder', 'voucher_refunded', 'voucher_entry_cancelled',
  'shop_confirmation', 'shop_pickup_changed'
));
