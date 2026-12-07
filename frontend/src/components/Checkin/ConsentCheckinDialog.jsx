import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api.js'
import { Button } from '../ui/button.jsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../ui/dialog.jsx'
import { pendingAmong, consentDialogCopy, markOffice } from '../../lib/consentPending.js'

const OFFLINE = { data: {}, online: false }

/** Who of the event waits for the consent (lib/consentPending.js); offline or on an error: nobody. */
export function useConsentPending(eventId, enabled = true) {
  const { data } = useQuery({
    queryKey: ['consent-pending', eventId],
    queryFn: () => api.participants.consentPending(eventId),
    enabled: !!eventId && enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
  return data ?? OFFLINE
}

/**
 * The check-in gate: gate(people, proceed) runs proceed() at once when nobody of `people` waits
 * for the consent, else asks first. Render `dialog` once in the page.
 */
export function useConsentGate(eventId, consent) {
  const qc = useQueryClient()
  const [ask, setAsk] = useState(null) // { entries, proceed }
  const gate = (people, proceed) => {
    const entries = pendingAmong(people, consent)
    if (entries.length) setAsk({ entries, proceed })
    else proceed()
  }
  const dialog = (
    <ConsentCheckinDialog
      ask={ask}
      onClose={() => setAsk(null)}
      onMarked={() => qc.invalidateQueries({ queryKey: ['consent-pending', eventId] })}
    />
  )
  return { gate, dialog }
}

function ConsentCheckinDialog({ ask, onClose, onMarked }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const copy = ask ? consentDialogCopy(ask.entries) : null

  const close = () => { setError(null); onClose() }
  const office = async () => {
    setBusy(true)
    setError(null)
    const { failed } = await markOffice(ask.entries, api.participants.consentOffice)
    setBusy(false)
    onMarked()
    if (failed.length) { setError(`Nie zapisano: ${failed.join('; ')}`); return }
    const { proceed } = ask
    close()
    proceed()
  }
  const skip = () => { const { proceed } = ask; close(); proceed() }

  return (
    <Dialog open={!!ask} onOpenChange={o => { if (!o && !busy) close() }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{copy?.title}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          <p className="text-sm text-apex-text">{copy?.text}</p>
          {copy?.list.length > 0 && (
            <ul className="space-y-1 text-sm text-apex-text-bright">
              {copy.list.map(e => (
                <li key={e.id}>{e.name}{e.minor && <span className="text-apex-muted"> (dziecko)</span>}</li>
              ))}
            </ul>
          )}
          {error && <p className="text-sm text-apex-red">{error}</p>}
        </DialogBody>
        <DialogFooter className="flex-wrap">
          <Button variant="outline" className="whitespace-nowrap" disabled={busy} onClick={close}>{copy?.cancel}</Button>
          <Button variant="outline" className="whitespace-nowrap" disabled={busy} onClick={skip}>{copy?.skip}</Button>
          <Button className="whitespace-nowrap" disabled={busy} onClick={office}>{busy ? 'Zapisywanie…' : copy?.office}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
