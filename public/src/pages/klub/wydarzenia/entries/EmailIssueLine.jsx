import { issueLineText } from '../../../../lib/entriesModel.js'

// The open e-mail delivery problems of one entry (list-event-registrations' deliveryIssues), one
// red line each under the name: „E-mail nie dotarł: … (23.11)”. The label is the server's
// (deliveryIssues.js); it carries no address. Long lines wrap under the name at 390 px. It stands
// on apex-surface: the red token on the light page background (#F5F5F8) is 4.44:1, on the surface
// 4.83:1 (light) and 4.79:1 (dark).
export default function EmailIssueLine({ r }) {
  const issues = r.deliveryIssues ?? []
  if (!issues.length) return null
  return issues.map((issue) => (
    <span key={`${issue.kind}:${issue.toRole}:${issue.at}`} data-testid="registration-email-issue"
      className="block w-fit max-w-[320px] -mx-1 px-1 bg-apex-surface font-sans text-xs text-apex-red [overflow-wrap:anywhere]">
      {issueLineText(issue)}
    </span>
  ))
}
