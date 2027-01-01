import Sheet from './Sheet.jsx'
import { mobileButton } from './buttons.js'

/**
 * Asked when an approval was refused because the race is live already.
 * @param {{ event: object, duplicates: object[], onApprove: () => void, onReject: () => void, onClose: () => void }} props
 */
export default function DuplicateSheet({ event, duplicates, onApprove, onReject, onClose }) {
  return (
    <Sheet
      title={`Duplikat? ${event.name}`}
      onClose={onClose}
      footer={<>
        <button type="button" onClick={onClose} className={`${mobileButton.plain} flex-1`}>Anuluj</button>
        <button type="button" onClick={onReject} className={`${mobileButton.danger} flex-1`}>Odrzuć</button>
        <button type="button" onClick={onApprove} className={`${mobileButton.primary} flex-1`}>Zatwierdź</button>
      </>}
    >
      <p className="mt-0 mb-2 font-mono text-[11px] uppercase text-apex-text">Już w kalendarzu</p>
      <ul className="m-0 p-0 list-none flex flex-col gap-2">
        {duplicates.map(d => (
          <li key={d.id} className="border border-apex-border-mid px-3 py-2">
            <span className="block text-apex-text-bright break-words">{d.name}</span>
            <span className="block font-mono text-[11px] text-apex-text break-words">{[d.date, d.location, d.source].filter(Boolean).join(' · ')}</span>
            {d.registration_url && <a href={d.registration_url} target="_blank" rel="noopener" className="text-sm text-green-400">Zapisy</a>}
          </li>
        ))}
      </ul>
    </Sheet>
  )
}
