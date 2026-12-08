import sgMail from '@sendgrid/mail';
import { convert } from 'html-to-text';

const FROM = process.env.SENDGRID_FROM_EMAIL || 'biuro@zatyrani.pl';
const TO = process.env.PIPELINE_ALERT_EMAIL;

const htmlToTextOptions = {
  wordwrap: 80,
  selectors: [
    { selector: 'a', options: { ignoreHref: false } },
    { selector: 'pre', format: 'block' },
  ],
};

function ensureConfig() {
  if (!process.env.SENDGRID_API_KEY) throw new Error('SENDGRID_API_KEY not set');
  if (!TO) throw new Error('PIPELINE_ALERT_EMAIL not set');
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
}

async function send({ subject, html }) {
  ensureConfig();
  const msg = {
    to: TO,
    from: FROM,
    subject,
    text: convert(html, htmlToTextOptions),
    html,
  };
  return sgMail.send(msg);
}

const escapeHtml = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export async function sendFailureEmail({ stepIndex, totalSteps, stepName, exitCode, stderrTail, logPath, durationMs }) {
  const subject = `[FAIL] LeszyRun pipeline step ${stepIndex}/${totalSteps} (${stepName})`;
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 720px; margin: 0 auto;">
      <h2 style="color: #dc2626;">⚠️ Pipeline failed</h2>
      <p><strong>Step ${stepIndex}/${totalSteps}:</strong> <code>${escapeHtml(stepName)}</code></p>
      <p><strong>Exit code:</strong> ${exitCode}</p>
      <p><strong>Step duration:</strong> ${(durationMs / 1000).toFixed(1)}s</p>
      <p><strong>Log file:</strong> <code>${escapeHtml(logPath)}</code></p>
      <h3>Last lines of stderr</h3>
      <pre style="background:#f5f5f5; padding:12px; overflow:auto; font-size:12px; line-height:1.4;">${escapeHtml(stderrTail) || '(empty)'}</pre>
      <p style="color:#666; font-size:12px;">LeszyRun daily pipeline · sent ${new Date().toISOString()}</p>
    </div>
  `;
  return send({ subject, html });
}

export async function sendDataQualityEmail({ stepName, report, logPath }) {
  const subject = `[WARN] LeszyRun data audit found issues`;
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 720px; margin: 0 auto;">
      <h2 style="color: #d97706;">🔎 Data audit findings</h2>
      <p>The pipeline completed, but <code>${escapeHtml(stepName)}</code> flagged rows that look wrong.
         Nothing was changed — this is a report.</p>
      <p><strong>Log file:</strong> <code>${escapeHtml(logPath)}</code></p>
      <h3>Report</h3>
      <pre style="background:#f5f5f5; padding:12px; overflow:auto; font-size:12px; line-height:1.4;">${escapeHtml(report) || '(empty)'}</pre>
      <p style="color:#666; font-size:12px;">LeszyRun daily pipeline · sent ${new Date().toISOString()}</p>
    </div>
  `;
  return send({ subject, html });
}

export async function sendStaleImageEmail({ stale, command }) {
  const subject = `[WARN] LeszyRun pipeline runs stale images`;
  const rows = stale.map((s) =>
    `<li><code>${escapeHtml(s.image)}</code> built ${escapeHtml(s.builtAt)}, newest commit to its code on main ${escapeHtml(s.newestCommitAt)}</li>`
  ).join('');
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 720px; margin: 0 auto;">
      <h2 style="color: #d97706;">Stale pipeline images</h2>
      <p>Today's pipeline ran on images built before the newest changes on <code>main</code>, so those fixes did not run:</p>
      <ul>${rows}</ul>
      <p>Rebuild on the host, from an up-to-date checkout of <code>main</code>:</p>
      <pre style="background:#f5f5f5; padding:12px;">${escapeHtml(command)}</pre>
      <p style="color:#666; font-size:12px;">LeszyRun daily pipeline · sent ${new Date().toISOString()}</p>
    </div>
  `;
  return send({ subject, html });
}

export async function sendNoOutputEmail({ rowsCreated, rowsUpdated, durationMs, logPath }) {
  const subject = `[WARN] LeszyRun pipeline ran clean but 0 scraper_all rows changed`;
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 720px; margin: 0 auto;">
      <h2 style="color: #f59e0b;">⚠️ Pipeline produced no output</h2>
      <p>Every step exited 0, but no rows in <code>scraper_all</code> were merged or enriched today.
         (The scheduler no longer publishes to <code>calendar_events</code> — that's a manual step.)</p>
      <ul>
        <li>Rows merged today: <strong>${rowsCreated}</strong></li>
        <li>Rows enriched today: <strong>${rowsUpdated}</strong></li>
        <li>Total duration: <strong>${(durationMs / 1000 / 60).toFixed(1)} min</strong></li>
      </ul>
      <p><strong>Log file:</strong> <code>${escapeHtml(logPath)}</code></p>
      <p>Likely causes: Supabase down, all source sites had no new events, or the scrapers/enricher silently no-oped.</p>
      <p style="color:#666; font-size:12px;">LeszyRun daily pipeline · sent ${new Date().toISOString()}</p>
    </div>
  `;
  return send({ subject, html });
}

export async function sendMissedRunEmail({ reason, lastSeenAt }) {
  const subject = `[ALERT] LeszyRun pipeline did not run`;
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 720px; margin: 0 auto;">
      <h2 style="color: #dc2626;">⏰ Pipeline missed its run</h2>
      <p>The 10:00 watchdog found no fresh heartbeat from the daily pipeline.</p>
      <ul>
        <li><strong>Reason:</strong> ${escapeHtml(reason)}</li>
        <li><strong>Last successful run:</strong> ${lastSeenAt ? escapeHtml(lastSeenAt) : '(never)'}</li>
      </ul>
      <p>Most likely the laptop or Docker Desktop was off at 08:00. To run manually:</p>
      <pre style="background:#f5f5f5; padding:12px;">docker compose exec scheduler npm run pipeline</pre>
      <p style="color:#666; font-size:12px;">LeszyRun watchdog · sent ${new Date().toISOString()}</p>
    </div>
  `;
  return send({ subject, html });
}
