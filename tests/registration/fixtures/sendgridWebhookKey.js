// A fixed P-256 key pair standing in for SendGrid's signed event webhook in tests only. The public
// half is SENDGRID_WEBHOOK_PUBLIC_KEY in tests/registration/functions.env; the private half signs
// test bodies (sendgridSign) and is worth nothing anywhere else.
import crypto from 'node:crypto'

export const SENDGRID_TEST_PUBLIC_KEY =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEaMKbBx4/JZNgj38swaJAm7/4aEPBgmkVB7t54Aj1KAq8lwLautNY9gpF9XkIgwbVErTQHh+3+MSuKNRBYAEm7w=='
export const SENDGRID_TEST_PRIVATE_KEY =
  'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg6dpa5L79WRpPIE2slf92p5lwPrVYugxeLBEDoQUoAuahRANCAARowpsHHj8lk2CPfyzBokCbv/hoQ8GCaRUHu3ngCPUoCryXAtq601j2CkX1eQiDBtUStNAeH7f4xK4o1EFgASbv'

/** The signature SendGrid sends: ECDSA SHA-256 over timestamp + body, DER, base64. */
export function sendgridSign(timestamp, rawBody) {
  const key = crypto.createPrivateKey({ key: Buffer.from(SENDGRID_TEST_PRIVATE_KEY, 'base64'), format: 'der', type: 'pkcs8' })
  return crypto.sign('sha256', Buffer.from(String(timestamp) + rawBody, 'utf8'), key).toString('base64')
}
