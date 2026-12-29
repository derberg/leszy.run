import { useState } from 'react'
import { participantChanges, draftProblem } from '../../lib/participantDraft.js'
import { teamLabelText, teamOptions, newTeamId, legAfterMove, hostTeamNameToSave, HOST_TEAM_NAME_MAX } from '../../lib/teamGroups.js'
import { Button } from '../ui/button.jsx'
import { Input } from '../ui/input.jsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../ui/dialog.jsx'

const stamp = (iso) => new Date(iso).toLocaleString('pl-PL')

/**
 * Every field of a runner, saved together with „Zapisz”. The draft belongs to
 * ParticipantsTable, above the switch between the two layouts, so turning a tablet neither
 * saves nor loses what was typed.
 *
 * @param {{ participant: object, draft: object, onDraft: (draft: object) => void, onSave: Function,
 *   onRenameTeam: Function, onClose: () => void }} props `draft`: typed values by field, plus `teamName`
 */
export default function ParticipantSheet({ participant: p, draft, onDraft, participants, categories, labels, teamCats, fixedLegCats, onSave, onRenameTeam, onClose }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)

  const value = (field) => draft[field] ?? p[field] ?? ''
  const set = (patch) => { setError(null); onDraft({ ...draft, ...patch }) }

  const categoryId = value('categoryId')
  const teamId = value('teamId')
  const team = labels.get(teamId)
  const options = teamOptions(participants, labels, categoryId)
  const { teamName, ...fields } = draft
  const body = participantChanges(p, fields)
  const newName = teamName === undefined ? null : hostTeamNameToSave(teamName, team?.name)
  const dirty = Object.keys(body).length > 0 || !!newName
  const problem = draftProblem(p, fields)

  const pickTeam = (v) => {
    const next = v === '__new' ? newTeamId() : v
    set({ teamId: next, teamLeg: legAfterMove(participants, next, p.id, fixedLegCats.has(categoryId)) ?? '', teamName: undefined })
  }

  const save = async () => {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      if (Object.keys(body).length) await onSave({ id: p.id, ...body })
      if (newName) await onRenameTeam({ teamId, name: newName })
      onClose()
    } catch (err) {
      setError(err.message)
      setSaving(false)
    }
  }

  const field = (name, label, props = {}, className) => (
    <Labelled label={label} className={className}>
      <Input value={value(name)} onChange={e => set({ [name]: e.target.value })} {...props} />
    </Labelled>
  )
  const select = 'h-11 w-full border border-apex-border-mid bg-apex-surface-2 px-3 text-apex-text'

  return (
    <Dialog open onOpenChange={o => { if (!o && !saving) onClose() }}>
      {/* A tap beside the sheet must not throw away what was typed. */}
      <DialogContent onInteractOutside={e => { if (dirty) e.preventDefault() }}>
        <DialogHeader>
          <DialogTitle>{p.bibNumber != null && `#${p.bibNumber} `}{p.firstName} {p.lastName}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <form id="participant-form" className="grid grid-cols-6 gap-3" onSubmit={e => { e.preventDefault(); if (dirty && !problem) save() }}>
            {field('bibNumber', 'Nr', { type: 'number', min: 1 }, 'col-span-2')}
            {field('tshirtSize', 'Koszulka', { autoCapitalize: 'characters' }, 'col-span-2')}
            <Labelled label="Płeć" className="col-span-2">
              <select className={select} value={value('gender')} onChange={e => set({ gender: e.target.value })}>
                <option value="">—</option>
                <option value="M">M</option>
                <option value="K">K</option>
              </select>
            </Labelled>
            {field('firstName', 'Imię', { autoComplete: 'off' }, 'col-span-3')}
            {field('lastName', 'Nazwisko', { autoComplete: 'off' }, 'col-span-3')}
            <Labelled label="Kategoria" className="col-span-6">
              <select className={select} value={categoryId} onChange={e => set({ categoryId: e.target.value })}>
                <option value="">— Brak —</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Labelled>
            {(teamId || teamCats.has(categoryId)) && (
              <Labelled label="Drużyna" className={teamId && fixedLegCats.has(categoryId) ? 'col-span-4' : 'col-span-6'}>
                <select className={select} value={teamId} onChange={e => pickTeam(e.target.value)}>
                  <option value="">— bez drużyny —</option>
                  {options.map(o => <option key={o.teamId} value={o.teamId}>{o.label} ({o.size})</option>)}
                  {teamId && !options.some(o => o.teamId === teamId) && <option value={teamId}>{teamLabelText(team) ?? 'nowa drużyna'}</option>}
                  <option value="__new">+ nowa drużyna</option>
                </select>
              </Labelled>
            )}
            {teamId && fixedLegCats.has(categoryId) && field('teamLeg', 'Zmiana', { type: 'number', min: 1 }, 'col-span-2')}
            {teamId && team?.host && teamId === p.teamId && (
              <Labelled label="Nazwa drużyny" className="col-span-6">
                <Input value={teamName ?? team.name ?? ''} placeholder={team.fallback} maxLength={HOST_TEAM_NAME_MAX} onChange={e => set({ teamName: e.target.value })} />
              </Labelled>
            )}
            {field('club', 'Klub', {}, 'col-span-6')}
            {field('phone', 'Telefon', { type: 'tel' }, 'col-span-6 sm:col-span-3')}
            {field('birthDate', 'Data urodzenia', { type: 'date', min: '1900-01-01' }, 'col-span-6 sm:col-span-3')}
            {field('email', 'E-mail', { type: 'email', autoCapitalize: 'none' }, 'col-span-6')}
            <button type="submit" hidden />
          </form>
          <dl className="mt-4 space-y-1 border-t border-apex-border pt-3 text-sm">
            <Info label="Zameldowanie">
              {p.checkin?.checkedInAt ? stamp(p.checkin.checkedInAt) : p.checkin ? `online (QR)${p.checkin.createdAt ? ` ${stamp(p.checkin.createdAt)}` : ''}` : 'brak'}
            </Info>
            <Info label="Chip"><span className="break-all font-mono">{p.rfidEpc || 'brak'}</span></Info>
            <Info label="SMS">{p.smsSentAt ? stamp(p.smsSentAt) : 'nie wysłano'}</Info>
            {p.withdrawnAt && <Info label="Nie startuje">od {stamp(p.withdrawnAt)}</Info>}
            <Info label="Emoji">{p.emoji || '🏃'}</Info>
          </dl>
        </DialogBody>
        <div className="shrink-0">
          {(error || (dirty && problem)) && <p className="border-t border-apex-border px-4 pt-3 text-sm text-apex-red">{error ?? problem}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={onClose}>Anuluj</Button>
            <Button type="submit" form="participant-form" disabled={!dirty || !!problem || saving}>{saving ? 'Zapisywanie…' : 'Zapisz'}</Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function Labelled({ label, className, children }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="mb-1 block text-xs font-bold uppercase tracking-wider text-apex-text">{label}</span>
      {children}
    </label>
  )
}

function Info({ label, children }) {
  return (
    <div className="flex gap-3">
      <dt className="w-28 shrink-0 text-apex-muted">{label}</dt>
      <dd className="min-w-0 text-apex-text">{children}</dd>
    </div>
  )
}
