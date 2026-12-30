import { POLICY_VERSION } from '../lib/policyVersion'

export default function PrivacyPolicy() {
  return (
    <article className="mx-auto max-w-3xl px-4 py-12 text-apex-text">
      <header className="mb-8">
        <h1 className="font-display text-4xl font-extrabold uppercase text-apex-text-bright">Privacy Policy</h1>
        <p className="mt-2 text-sm text-apex-muted">Version {POLICY_VERSION}</p>
      </header>

      <section id="administrator">
        <h2 className="font-display text-2xl uppercase">1. Data Controller</h2>
        <p className="mt-3">Wookiee Łukasz Górnicki, ul. Wierzbowa 2, 44-144 Nieborowice, Poland, NIP (tax ID) 6292248418, REGON 385416140, operating the LESZY.RUN service. Contact: <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</p>
        <p className="mt-3"><strong>LESZY.RUN is the sole data controller for all personal data processed within the service — regardless of whether the data was provided directly during account registration or obtained from a race organiser upon import of the start list.</strong> The race organiser remains the controller of data within their own registration system, but once data has been transferred to LESZY.RUN, the sole controller of that data within our database is LESZY.RUN. All requests (access, erasure, rectification, objection) should be directed to <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</p>
        <p className="mt-3"><strong>Exception: gift vouchers.</strong> LESZY.RUN sells a gift voucher for a race entry in the name and on behalf of the organiser of that race. The controller of the voucher order data (the buyer's details, the occasion, the dedication, the „Od kogo” (from) signature, the acceptances) is the organiser, and LESZY.RUN processes it on the organiser's behalf as a processor, under a data processing agreement (Art. 28 GDPR). LESZY.RUN is the controller of the buyer's account data and of the payment and refund data. The race page names the organiser and how to contact them.</p>
      </section>

      <section id="zakres" className="mt-8">
        <h2 className="font-display text-2xl uppercase">2. Scope of Data Processed</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>User account:</strong> email address, username, display name, phone number (optional), date of birth, gender, city, voivodeship, club.</li>
          <li><strong>Race participant (imported by organiser):</strong> first name, last name, bib number, category, RFID tag, phone number (optional), email address (optional).</li>
          <li><strong>Timing measurements:</strong> raw gate readings, confirmed crossings, checkpoint observations, final results.</li>
          <li><strong>Check-in:</strong> acknowledgement of the race regulations, timestamps, required documents.</li>
          <li><strong>Analytics:</strong> Google Analytics 4 cookies — only after consent has been given.</li>
          <li><strong>Gift voucher (buyer):</strong> the buyer's first and last name, email address and account (buying requires being logged in, or a code from an email that logs into the account or creates it), the race and competition, the amount, the expiry date, the occasion, the dedication (up to 120 characters) and the „Od kogo” (from) signature (up to 40 characters) — text typed by the buyer, which may contain the buyer's and the recipient's data; the acceptances of the service terms and of the statement „Niewykorzystany wygasa bez zwrotu” (an unused voucher expires without a refund) (kind, text version, date, IP address, browser identifier); the voucher code, its status and the dates of its use, expiry and reminders; payment and refund data (amounts, status, the dpay.pl payment operator's transaction ID). We do not receive card details or online banking credentials — you give them only to the payment operator.</li>
          <li><strong>Starred events (favourites):</strong> the list of events marked with a star, associated with the user account.</li>
          <li><strong>Acceptance of the Terms of Service and the privacy policy, and the cookie banner choice (logged-in users):</strong> account identifier, decision, kind (acceptance at first login or a choice in the cookie banner), policy version, date and time, IP address and browser identifier. The banner choice of a visitor who is not logged in is stored only in their browser.</li>
          <li><strong>Consent to marketing emails:</strong> your answers to the consent question: account identifier, decision (consent, refusal or withdrawal of consent), the full text of the consent and its version, the place where the answer was given (e.g. profile settings), and the date and time. We do not store an IP address or browser identifier with them.</li>
        </ul>
      </section>

      <section id="cele" className="mt-8">
        <h2 className="font-display text-2xl uppercase">3. Purposes and Legal Bases for Processing</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>User account:</strong> Art. 6(1)(b) GDPR — performance of a contract for the provision of electronic services.</li>
          <li><strong>Race participation (data from organiser):</strong> Art. 6(1)(f) GDPR — legitimate interest of LESZY.RUN (provision of race timing services and maintenance of a sports archive). A participant may object at any time — in such a case, their data will be anonymised.</li>
          <li><strong>Timing measurements:</strong> Art. 6(1)(f) GDPR — legitimate interest (integrity and verifiability of results).</li>
          <li><strong>Public results and archive:</strong> Art. 6(1)(f) GDPR — legitimate interest (sports archive, transparency).</li>
          <li><strong>SMS check-in:</strong> Art. 6(1)(b) GDPR — performance of a contract.</li>
          <li><strong>Analytics:</strong> Art. 6(1)(a) GDPR — consent given via the cookie banner.</li>
          <li><strong>Log of acceptances and cookie banner choices:</strong> Art. 6(1)(f) GDPR — legitimate interest (demonstrating that the Terms of Service were accepted and that consent was given, refused or withdrawn).</li>
          <li><strong>Gift voucher:</strong> selling the voucher on behalf of the organiser, taking the payment, issuing the code and holding a place in the competition, printing the voucher (a PDF made in your browser), reminders of its expiry, refunds and settlement with the organiser — Art. 6(1)(b) GDPR (the voucher sale contract); keeping payment records — Art. 6(1)(c) GDPR (tax law); evidence of the accepted terms, including „Niewykorzystany wygasa bez zwrotu” (an unused voucher expires without a refund) — Art. 6(1)(f) GDPR (establishing, exercising and defending legal claims). We remind you of an unused voucher by email 7 days and 2 days before it expires; a reminder that would fall before the purchase is not sent. The organiser may also send you a reminder with a button in the race panel, at most once every 24 hours per voucher; the service sends it to your email address, which the organiser does not see.</li>
          <li><strong>Starred events and notifications:</strong> Art. 6(1)(b) GDPR — performance of a contract (event-following feature). The list of followed events is stored on the account. An event you register yourself, another person or your child for through LESZY.RUN is added to it automatically once the entry is confirmed; you can remove the star at any time. The list is used for in-app notifications and for a weekly email digest about two kinds of events in the races you follow: registration has opened (a registration link appeared) and 7 days or fewer are left until registration closes (we do not send the latter when you already have a confirmed entry for that event on LESZY.RUN or the event was cancelled). The digest is sent on Mondays and only when such an event has occurred since your last message. It is part of the event-following feature and since 20 December 2026 it is on for every account, including accounts where it was previously turned off — legal basis: Art. 6(1)(b) GDPR. You can turn it off with the unsubscribe link („Wypisz się”) in every message, with your email program's unsubscribe button or in your profile settings. If you have set a club, other members of your club can see which events you are following — you can turn this off in the privacy settings in your profile. Followed-event data is included in the data export (Art. 15/20) and deleted on account deletion (Art. 17).</li>
          <li><strong>Marketing emails:</strong> commercial and marketing information about what is new at LESZY.RUN and its services, about races and about offers from the service's partners — Art. 6(1)(a) GDPR in conjunction with Art. 398 of the Polish Electronic Communications Law (Prawo komunikacji elektronicznej) (consent). We send them to the account's email address and only to people whose consent is in force. The sender is always LESZY.RUN alone; organisers and partners do not receive your address. Consent is voluntary, and not giving it does not affect your account, club or race entries. We keep the answers to demonstrate that consent was given or withdrawn and to defend against claims, and a refusal also so that we do not ask again — Art. 6(1)(f) GDPR (legitimate interest). This consent does not cover the weekly digest of followed events, which is turned off separately.</li>
        </ul>
      </section>

      <section id="retencja" className="mt-8">
        <h2 className="font-display text-2xl uppercase">4. Retention Periods</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>User account data:</strong> indefinitely, until a request for account deletion is made.</li>
          <li><strong>Raw gate readings (gate_events, gate_crossings):</strong> 90 days after the race ends (automatic purge).</li>
          <li><strong>Race results:</strong> indefinitely (archive). Upon account deletion — anonymised in results (labelled as "Anonymous Participant").</li>
          <li><strong>Gift voucher:</strong> the dedication and the „Od kogo” (from) signature — 30 days after the race day (Polish time), or, for an order that expired unpaid or was cancelled, 30 days after it expired or was cancelled (deleted automatically). A paid or refunded order, with the buyer's name, email address and acceptances — as payment records: 5 years from the end of the calendar year in which the payment was made. For an order that expired unpaid or was cancelled, after 30 days we delete the IP address and browser identifier of its acceptances, and, if no money was ever paid, also the buyer's name and email address. The occasion (chosen from a list) stays with the order.</li>
          <li><strong>Consent logs (consent_log):</strong> indefinitely (proof of consent). When the account is deleted, we remove the IP address and browser identifier from them, and the record stays linked only to the identifier of the anonymised account.</li>
          <li><strong>Consent to marketing emails:</strong> the record of a consent given and of its withdrawal — until the consent is withdrawn or the account is deleted, and then as evidence for the limitation period of legal claims; the record of a refusal — until the account is deleted, and then for the same period. After account deletion the records are linked only to the identifier of the anonymised account, without the email address.</li>
          <li><strong>GA4 analytics data:</strong> 14 months (Google configuration).</li>
        </ul>
        <p className="mt-3"><strong>After an account is deleted on LESZY.RUN, the same email address cannot be used to register again.</strong> This is a deliberate policy — account deletion is final and irreversible.</p>
      </section>

      <section id="odbiorcy" className="mt-8">
        <h2 className="font-display text-2xl uppercase">5. Recipients of Data</h2>
        <p className="mt-3">The full list of data processors, including links to their Data Processing Agreements (DPAs), is available at: <a href="/podmioty-przetwarzajace" className="text-apex-yellow underline">/podmioty-przetwarzajace</a>.</p>
        <p className="mt-3">We use the following processors: Supabase, Inc. (database and authentication), Vercel, Inc. (hosting), SMSAPI sp. z o.o. (SMS), Twilio Inc. / SendGrid (transactional email and, with the recipient's consent, marketing email), Google Ireland Ltd. (GA4 analytics).</p>
        <p className="mt-3"><strong>Gift vouchers.</strong> The race organiser sees in the panel and in the CSV export of sold vouchers the buyer's name, a masked code (only its beginning and last two characters), the competition, the amount, the purchase date, the expiry date and the voucher's status — never the buyer's email address, the dedication or the „Od kogo” (from) signature. The occasion, dedication and signature go only to the buyer's order page, the buyer's emails and the voucher PDF, which the buyer downloads and passes on; the recipient gets whatever the buyer passes on (the PDF holds the code, the race, the competition, the expiry date, the dedication and the „Od kogo” signature). Neither the voucher nor the buyer appears on the start list, the race page or in the results. Payments are handled by Payments Lab sp. z o.o. (dpay.pl), the payment operator, which also processes the payer's data as a separate controller.</p>
      </section>

      <section id="prawa" className="mt-8">
        <h2 className="font-display text-2xl uppercase">6. Rights of Data Subjects</h2>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Right of access (Art. 15):</strong> the "Download my data" button in the <a href="/profil" className="text-apex-yellow underline">/profil</a> section.</li>
          <li><strong>Right to rectification (Art. 16):</strong> profile editing in <a href="/profil" className="text-apex-yellow underline">/profil</a>.</li>
          <li><strong>Right to erasure (Art. 17):</strong> the "Delete account" button in the <a href="/profil" className="text-apex-yellow underline">/profil</a> section.</li>
          <li><strong>Right to restriction of processing (Art. 18):</strong> contact <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</li>
          <li><strong>Right to data portability (Art. 20):</strong> JSON export available in <a href="/profil" className="text-apex-yellow underline">/profil</a>.</li>
          <li><strong>Right to object (Art. 21):</strong> contact <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</li>
          <li><strong>Withdrawal of consent:</strong> at any time. Cookies: the "Manage cookies" link in the footer. Marketing emails: the link in every such message or the profile settings in <a href="/profil" className="text-apex-yellow underline">/profil</a>. Withdrawing consent does not affect the lawfulness of processing carried out before the withdrawal.</li>
        </ul>
        <p className="mt-3"><strong>Gift vouchers.</strong> The data export covers your voucher orders: the competition, code, expiry date, status, occasion, dedication and „Od kogo” (from) signature, and the acceptances (kind, text version, date, IP address, browser identifier). You also see your paid vouchers in your account, in „Moje zapisy” (my entries), under „Kupione vouchery” (purchased vouchers), without the occasion, dedication or signature. Deleting your account cancels a voucher order awaiting payment and removes your name, email address, dedication and „Od kogo” signature from your orders, and the IP address and browser identifier from the acceptances; the amounts, statuses, transaction IDs and the acceptances themselves stay as payment records. A paid, unused voucher stays valid and keeps its place in the competition — the code is a bearer right, so whoever holds it can still register with it — but no confirmation or reminder reaches the deleted address any more, the organiser's included. Requests about voucher order data can go to the organiser (the controller of that data) or to <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a> — we will pass them on to the organiser.</p>
      </section>

      <section id="skarga" className="mt-8">
        <h2 className="font-display text-2xl uppercase">7. Right to Lodge a Complaint with a Supervisory Authority</h2>
        <p className="mt-3">You have the right to lodge a complaint with the President of the Personal Data Protection Office (UODO): <a href="https://uodo.gov.pl/pl/p/skargi" className="text-apex-yellow underline" target="_blank" rel="noopener">https://uodo.gov.pl/pl/p/skargi</a>.</p>
      </section>

      <section id="cookies" className="mt-8">
        <h2 className="font-display text-2xl uppercase">8. Cookies</h2>
        <p className="mt-3">The service uses two categories of cookies:</p>
        <ul className="mt-3 list-disc space-y-2 pl-6">
          <li><strong>Necessary</strong> (e.g. theme settings, login session) — used without requiring consent, on the basis of Art. 6(1)(f) GDPR (operation of the service).</li>
          <li><strong>Analytics</strong> (Google Analytics 4) — used only after consent has been given via the cookie banner. Consent may be withdrawn at any time via the "Manage cookies" link in the footer.</li>
        </ul>
      </section>

      <section id="scrapers" className="mt-8">
        <h2 className="font-display text-2xl uppercase">9. Race Event Data</h2>
        <p className="mt-3">From publicly available websites of race organisers, we aggregate only information about events (name, date, location, distances, link to registration). <strong>We do not process personal data of organisers or participants from those sources.</strong></p>
      </section>

      <section id="zmiany" className="mt-8">
        <h2 className="font-display text-2xl uppercase">10. Policy Changes</h2>
        <p className="mt-3">Current policy version: <strong>{POLICY_VERSION}</strong>. The change history is available in the public repository: <a href="https://github.com/derberg/BeepBeep/commits/main/public/src/pages/PolitykaPrywatnosci.jsx" className="text-apex-yellow underline" target="_blank" rel="noopener">GitHub</a>.</p>
        <p className="mt-3">In the event of material changes to this policy, users will be asked to re-consent via the cookie banner.</p>
      </section>

      <section id="kontakt" className="mt-8">
        <h2 className="font-display text-2xl uppercase">11. Contact</h2>
        <p className="mt-3">All questions regarding the processing of personal data: <a href="mailto:lukasz@leszy.run" className="text-apex-yellow underline">lukasz@leszy.run</a>.</p>
      </section>
    </article>
  )
}
