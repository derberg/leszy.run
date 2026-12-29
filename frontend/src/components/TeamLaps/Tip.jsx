import { Tooltip } from '../ui/tooltip.jsx'

export function Tip({ text, children }) {
  return <Tooltip content={<div className="max-w-72 font-normal normal-case tracking-normal text-apex-text">{text}</div>}>{children}</Tooltip>
}
