import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api.js'
import { teamLabels, teamLabelText } from '../../lib/teamGroups.js'
import { Button } from '../ui/button.jsx'
import RfidAssignDialog from '../ParticipantsTable/RfidAssignDialog.jsx'
import { Wifi, Printer } from 'lucide-react'
import { batonTagClashes } from '../../lib/batons.js'
import { teamRoster, personText, bibText } from '../../lib/teamRoster.js'
import { printTeamRoster } from '../../lib/teamRosterPrint.js'

const shortEpc = (epc) => epc.length > 8 ? `…${epc.slice(-6)}` : epc

export default function TeamsTab({ eventId, eventName, categories }) {
  const qc = useQueryClient()
  const [target, setTarget] = useState(null) // { teamId, label }
  const [error, setError] = useState(null)

  const relayCats = (categories || []).filter(c => c.teamMode === 'relay_free')

  const { data: participants = [] } = useQuery({
    queryKey: ['participants', eventId],
    queryFn: () => api.participants.list(eventId),
  })
  const { data: teamNames = {}, isLoading: namesLoading } = useQuery({
    queryKey: ['team-names', eventId],
    queryFn: () => api.participants.teamNames(eventId),
    enabled: relayCats.length > 0,
    staleTime: 60_000,
  })
  const { data: captains = {}, isLoading: captainsLoading } = useQuery({
    queryKey: ['team-captains', eventId],
    queryFn: () => api.participants.teamCaptains(eventId),
    enabled: relayCats.length > 0,
    staleTime: 60_000,
  })
  const { data: batons = [] } = useQuery({
    queryKey: ['team-batons', eventId],
    queryFn: () => api.teamBatons.list(eventId).then(r => r.data ?? r),
    enabled: relayCats.length > 0,
  })

  const refresh = () => qc.invalidateQueries({ queryKey: ['team-batons', eventId] })

  const setBaton = useMutation({
    mutationFn: ({ teamId, epc }) => api.teamBatons.put(eventId, teamId, epc),
    onSuccess: () => { setError(null); refresh() },
    onError: (err) => setError(err.message),
  })
  // The baton tag read from the reader dialog. A refusal rejects mutateAsync, which the dialog
  // shows inline; the page-level error stays for the other actions.
  const assignBaton = useMutation({
    mutationFn: ({ teamId, epc }) => api.teamBatons.put(eventId, teamId, epc),
    onSuccess: () => { setError(null); refresh(); setTarget(null) },
  })

  const labels = teamLabels(participants, teamNames)
  const batonOf = Object.fromEntries(batons.filter(b => b.epc).map(b => [b.teamId, b.epc]))
  const clashes = batonTagClashes(batons, participants)
  const roster = teamRoster(relayCats, participants, labels, captains)

  if (relayCats.length === 0) {
    return <div className="py-12 text-center text-apex-muted text-sm">Brak kategorii sztafetowych.</div>
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="text-xs text-terrain-burgundy border border-red-200 bg-red-50 px-3 py-2">{error}</p>
      )}
      <div className="flex justify-end">
        <Button size="sm" variant="outline" className="whitespace-nowrap" disabled={namesLoading || captainsLoading} onClick={() => setError(printTeamRoster(eventName || '', roster) ? null : 'Przeglądarka zablokowała nowe okno.')}>
          <Printer size={13} className="mr-1.5" />Drukuj / PDF
        </Button>
      </div>
      {roster.map(({ category: cat, teams }) => {
        return (
          <section key={cat.id} className="border border-apex-border bg-apex-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-apex-border px-4 py-3">
              <h2 className="font-display text-xl uppercase tracking-wider text-apex-text-bright">{cat.name}</h2>
            </div>
            <ul className="divide-y divide-apex-border">
              {teams.map(t => {
                const epc = batonOf[t.teamId]
                return (
                  <li key={t.teamId} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5">
                    <div className="w-8 shrink-0 font-mono text-lg font-bold text-apex-yellow">{t.number}</div>
                    <div className="min-w-0 flex-1 basis-40">
                      <div className="truncate text-sm text-apex-text-bright">{t.text}</div>
                      <div className="truncate text-xs text-apex-text">
                        {t.captain ? <>kpt. {personText(t.captain)} <span className="font-mono">{bibText(t.captain)}</span></> : <span className="text-apex-muted">kapitan nieznany</span>}
                      </div>
                      <div className="font-mono text-xs text-apex-muted">{t.members.filter(p => p.bibNumber != null).map(p => p.bibNumber).sort((a, b) => a - b).map(b => `#${b}`).join(' ') || '—'}</div>
                      {clashes.has(t.teamId) && <div className="text-xs text-apex-red">Tag pałki jest też tagiem zawodnika</div>}
                    </div>
                    <div className="whitespace-nowrap text-xs font-mono">
                      {epc ? (
                        <span className="flex items-center gap-1 text-apex-yellow" title={epc}><Wifi size={11} />{shortEpc(epc)}</span>
                      ) : (
                        <span className="text-apex-red">brak pałki</span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" className="whitespace-nowrap" onClick={() => setTarget({ teamId: t.teamId, label: t.text })}>Przypisz</Button>
                      {epc && (
                        <Button size="sm" variant="outline" className="whitespace-nowrap" disabled={setBaton.isPending} onClick={() => setBaton.mutate({ teamId: t.teamId, epc: null })}>Usuń</Button>
                      )}
                    </div>
                  </li>
                )
              })}
              {teams.length === 0 && <li className="px-4 py-6 text-center text-sm text-apex-muted">Brak drużyn.</li>}
            </ul>
          </section>
        )
      })}

      {target && (
        <RfidAssignDialog
          label={target.label}
          onAssign={(epc) => assignBaton.mutateAsync({ teamId: target.teamId, epc })}
          onClose={() => setTarget(null)}
        />
      )}
    </div>
  )
}
