import { issueLineText } from '../../../../lib/entriesModel.js'

// The open e-mail delivery problems of one entry (list-event-registrations' deliveryIssues), one
// red line each under the name: „E-mail nie dotarł: … (23.11)”. The label is the server's
// (deliveryIssues.js); it carries no address. Long lines wrap under the name at 390 px. Its red is
// apex-red-text: apex-red in dark mode, a darker red in light mode, where apex-red on the page
// background is under 4.5:1.
export default function EmailIssueLine({ r }) {
  const issues = r.deliveryIssues ?? []
  if (!issues.length) return null
  return issues.map((issue) => (
    <span key={`${issue.kind}:${issue.toRole}:${issue.at}`} data-testid="registration-email-issue"
      className="block max-w-[320px] font-sans text-xs text-apex-red-text [overflow-wrap:anywhere]">
      {issueLineText(issue)}
    </span>
  ))
}
