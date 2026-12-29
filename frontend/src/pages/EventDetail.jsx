import { useParams, Link, useSearchParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, useEffect, useRef } from 'react'
import { api } from '../lib/api.js'
import { copyText } from '../lib/copyText.js'
import { useWsEvent } from '../lib/ws.js'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs.jsx'
import { Button } from '../components/ui/button.jsx'
import { Badge } from '../components/ui/badge.jsx'
import { Input } from '../components/ui/input.jsx'
import { Card, CardHeader, CardTitle, CardContent } from '../components/ui/card.jsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody, DialogFooter } from '../components/ui/dialog.jsx'
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../components/ui/select.jsx'
import { AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from '../components/ui/alert-dialog.jsx'
import { useOpening } from '../lib/useOpening.js'
import { useIsDesktop } from '../lib/useIsDesktop.js'
import { MoreMenu } from '../components/ui/more-menu.jsx'
import ParticipantsTable from '../components/ParticipantsTable/ParticipantsTable.jsx'
import ImportSection from '../components/ImportWizard/ImportSection.jsx'
import TeamsTab from '../components/Teams/TeamsTab.jsx'
import VisionAudit from '../components/VisionAudit/VisionAudit.jsx'
import LinkQrButton from '../components/LinkQrButton.jsx'
import { Flag, Users, UsersRound, Tag, Settings, Plus, Trash2, Pencil, ExternalLink, Copy, FileText, RefreshCw, ClipboardCopy, Eye, EyeOff, Handshake, Upload, X, Terminal, Info, ChevronDown, Camera } from 'lucide-react'

const VALID_TABS = ['categories', 'participants', 'teams', 'rfid', 'camera', 'checkpoints', 'settings', 'documents', 'partners']

// Legend for CheckpointAgentBadge below — keep classes in exact sync with that
// component so the swatches shown here match the real badges pixel-for-pixel.
const AGENT_STATUS_LEGEND = [
  {
    label: 'Brak agenta RPi',
    classes: 'border-apex-border text-apex-dim',
    desc: 'Żaden Raspberry Pi nie zgłosił się dla tego punktu.',
  },
  {
    label: 'RPi: skonfigurowany',
    classes: 'border-apex-border bg-apex-surface-2 text-apex-muted',
    desc: (
      <>
        Agent połączony, ale <strong className="text-apex-text-bright">jeszcze NIE nagrywa</strong> (Start nie wykonany albo się nie powiódł, np. błąd logowania do czytnika).{' '}
        <strong className="text-apex-text-bright">To NIE jest stan docelowy</strong> — sprawdź Pi.
      </>
    ),
  },
  {
    label: 'RPi: uzbrojony — czeka na start',
    classes: 'border-apex-cyan/40 bg-apex-cyan-dim/40 text-apex-cyan',
    desc: 'Wystartowany; ignoruje odczyty z czytnika do momentu startu biegu w systemie.',
  },
  {
    label: 'RPi: nasłuchuje',
    classes: 'border-green-700 bg-green-950/30 text-green-400',
    desc: 'Nagrywa przejścia zawodników. Stan docelowy podczas biegu.',
  },
  {
    label: 'RPi OFFLINE',
    classes: 'border-apex-red/40 bg-apex-red-dim/40 text-apex-red',
    desc: 'Brak sygnału od ponad ~60 s (utrata zasilania/sieci).',
  },
]

const RPI_READER_IP_DEFAULT = '169.254.1.1'
const RPI_MQTT_HOST_DEFAULT = '169.254.1.100'
const RPI_READER_USER_DEFAULT = 'root'
const RPI_READER_PASSWORD_DEFAULT = ''

// Single-quote a shell value so special chars (!, $, spaces, …) survive copy-paste.
// bash history expansion eats a bare `!` (e.g. an R700 password), so free-text
// fields (reader login/password) MUST be quoted. Embedded single quotes → '\''.
function shq(v) {
  return `'${String(v ?? '').replace(/'/g, `'\\''`)}'`
}

function buildRpiCommand({ eventId, checkpointId, pin, readerIp, mqttHost, readerUser, readerPassword }) {
  const pinValue = pin || '<PIN — wygeneruj w Ustawieniach>'
  return [
    'cd ~/leszyrun/checkpoint-agent',
    `AUTOCONFIG_EVENT_ID=${eventId} \\`,
    `AUTOCONFIG_CHECKPOINT_ID=${checkpointId} \\`,
    `AUTOCONFIG_PIN=${pinValue} \\`,
    `AUTOCONFIG_READER_IP=${readerIp} \\`,
    `AUTOCONFIG_MQTT_HOST=${mqttHost} \\`,
    `AUTOCONFIG_READER_USER=${shq(readerUser)} \\`,
    `AUTOCONFIG_READER_PASSWORD=${shq(readerPassword)} \\`,
    'npm start',
  ].join('\n')
}

const TEAM_MODE_LABEL = { relay_free: 'Sztafeta · dowolna kolejność', relay: 'Sztafeta · stała kolejność' }

export default function EventDetail() {
  const { id } = useParams()
  const isDesktop = useIsDesktop()
  const [searchParams, setSearchParams] = useSearchParams()
  const qc = useQueryClient()

  const activeTab = VALID_TABS.includes(searchParams.get('tab')) ? searchParams.get('tab') : 'categories'
  const setTab = (tab) => setSearchParams({ tab }, { replace: true })

  const { data: event } = useQuery({ queryKey: ['events', id], queryFn: () => api.events.get(id) })
  const { data: categories = [] } = useQuery({
    queryKey: ['categories', id],
    queryFn: () => api.categories.list(id).then(rows => rows.map(r => r.category || r)),
  })

  const { data: checkpoints = [] } = useQuery({
    queryKey: ['checkpoints', id],
    queryFn: () => api.checkpoints.list(id),
  })

  // Live status of Raspberry-Pi checkpoint agents — polled so the admin sees
  // configured → armed_waiting → listening transitions without refreshing.
  const { data: checkpointAgents = [] } = useQuery({
    queryKey: ['checkpoint-agents', id],
    queryFn: () => api.checkpoints.agents(id),
    refetchInterval: 5000,
  })
  const agentsByCheckpoint = Object.fromEntries(checkpointAgents.map(a => [a.checkpointId, a]))

  const createCheckpoint = useMutation({
    mutationFn: (body) => api.checkpoints.create(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['checkpoints', id] }),
  })

  const updateCheckpoint = useMutation({
    mutationFn: ({ id: cpId, ...body }) => api.checkpoints.update(cpId, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['checkpoints', id] }),
  })

  const deleteCheckpoint = useMutation({
    mutationFn: api.checkpoints.delete,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['checkpoints', id] }),
  })

  const [cpDialog, setCpDialog] = useState(false)
  const [cpForm, setCpForm] = useState({ name: '', kmMarker: '', categoryIds: [], private: false })
  const [editingCp, setEditingCp] = useState(null)
  const cpOpening = useOpening(cpDialog && (editingCp?.id ?? 'new'))
  const [showAgentLegend, setShowAgentLegend] = useState(false)

  // Raspberry Pi command modal — reuses the same checkpoint-agent PIN shown in Ustawienia
  const { data: checkpointPinData } = useQuery({
    queryKey: ['checkpointPin', id],
    queryFn: () => api.secrets.getCheckpointPin(id),
  })
  // The volunteer page needs this PIN to send entries (checkpoint-write), so
  // the link carries it; the page moves it off the address bar on arrival.
  const volunteerLink = (cp) => {
    const pin = checkpointPinData?.checkpointPin
    return `https://leszy.run/events/${event?.slug || ''}/volunteer?checkpoint=${cp.id}${pin ? `&pin=${pin}` : ''}`
  }
  const [rpiCp, setRpiCp] = useState(null)
  const [rpiReaderIp, setRpiReaderIp] = useState(RPI_READER_IP_DEFAULT)
  const [rpiMqttHost, setRpiMqttHost] = useState(RPI_MQTT_HOST_DEFAULT)
  const [rpiReaderUser, setRpiReaderUser] = useState(RPI_READER_USER_DEFAULT)
  const [rpiReaderPassword, setRpiReaderPassword] = useState(RPI_READER_PASSWORD_DEFAULT)
  const [rpiPasswordVisible, setRpiPasswordVisible] = useState(false)
  const [rpiCopied, setRpiCopied] = useState(false)

  const openRpiDialog = (cp) => {
    setRpiCp(cp)
    setRpiReaderIp(RPI_READER_IP_DEFAULT)
    setRpiMqttHost(RPI_MQTT_HOST_DEFAULT)
    setRpiReaderUser(RPI_READER_USER_DEFAULT)
    setRpiReaderPassword(RPI_READER_PASSWORD_DEFAULT)
    setRpiPasswordVisible(false)
    setRpiCopied(false)
  }

  const [catDialog, setCatDialog] = useState(false)
  const [catForm, setCatForm] = useState({ name: '', slug: '', untimed: false, teamMode: 'none', teamLapCount: '', teamLapMeters: '' })
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false)
  const [editingCat, setEditingCat] = useState(null)
  const [slugError, setSlugError] = useState('')

  const toSlug = (str) => str
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // strip diacritics (ą→a, ę→e, etc.)
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

  const isSlugTaken = (slug, excludeId = null) =>
    categories.some(c => c.slug === slug && c.id !== excludeId)

  const toUniqueSlug = (str, excludeId = null) => {
    const base = toSlug(str)
    if (!isSlugTaken(base, excludeId)) return base
    let n = 2
    while (isSlugTaken(`${base}-${n}`, excludeId)) n++
    return `${base}-${n}`
  }
  const [rfidOpen, setRfidOpen] = useState(false)
  const [rfidForm, setRfidForm] = useState({})

  const closeCatDialog = () => {
    setCatDialog(false)
    setCatForm({ name: '', slug: '', untimed: false, teamMode: 'none', teamLapCount: '', teamLapMeters: '' })
    setSlugManuallyEdited(false)
    setEditingCat(null)
    setSlugError('')
  }

  const catOpening = useOpening(catDialog && (editingCat?.id ?? 'new'))
  const createCat = useMutation({
    mutationFn: (body) => api.categories.create(id, body),
    onMutate: () => catOpening.current,
    onSuccess: (_, __, own) => { qc.invalidateQueries({ queryKey: ['categories', id] }); if (own === catOpening.current) closeCatDialog() },
    onError: (err, __, own) => { if (own !== catOpening.current) return; if (err.message?.includes('unique') || err.message?.includes('duplicate')) setSlugError('Kategoria z tym ID już istnieje') },
  })

  const updateCat = useMutation({
    mutationFn: ({ id: catId, ...body }) => api.categories.update(catId, body),
    onMutate: () => catOpening.current,
    onSuccess: (_, __, own) => { qc.invalidateQueries({ queryKey: ['categories', id] }); if (own === catOpening.current) closeCatDialog() },
    onError: (err, __, own) => { if (own !== catOpening.current) return; if (err.message?.includes('unique') || err.message?.includes('duplicate')) setSlugError('Kategoria z tym ID już istnieje') },
  })

  const deleteCat = useMutation({
    mutationFn: api.categories.delete,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['categories', id] }),
  })

  const updateEvent = useMutation({
    mutationFn: (body) => api.events.update(id, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['events', id] }),
  })

  const openCatEdit = (cat) => {
    setEditingCat(cat)
    setCatForm({ name: cat.name, slug: cat.slug, untimed: !!cat.untimed, teamMode: cat.teamMode ?? 'none', teamLapCount: cat.teamLapCount ?? '', teamLapMeters: cat.teamLapMeters ?? '' })
    setSlugManuallyEdited(true)
    setCatDialog(true)
  }
  const openCpEdit = (cp) => {
    setEditingCp(cp)
    setCpForm({ name: cp.name, kmMarker: cp.kmMarker ?? '', categoryIds: cp.categoryIds || [], private: cp.private ?? false, isNearFinish: cp.isNearFinish ?? false, isFinish: cp.isFinish ?? false, recordEveryPass: cp.recordEveryPass ?? false })
    setCpDialog(true)
  }

  if (!event) return <div className="text-apex-muted text-sm py-8">Ładowanie...</div>

  const participantsImport = (
    <ImportSection
      title="Importuj uczestników z CSV"
      description="CSV z kolumnami: first_name, last_name, email, gender, birth_year, club, category_id"
      example={"first_name,last_name,email,gender,birth_year,club,category_id\nJan,Kowalski,jan@example.com,M,1990,KS Biega,bieg-5km"}
      onImport={(fd) => api.participants.importCsv(id, fd)}
      invalidateKey={['participants', id]}
    />
  )

  return (
    <div>
      {/* On a phone the same three things are in the top bar and the bottom menu. */}
      {isDesktop && <div className="flex items-start justify-between mb-6">
        <div>
          <h1 className="font-display text-4xl uppercase tracking-widest text-apex-text-bright">{event.name}</h1>
          {event.location && <p className="text-apex-muted text-sm mt-1">{event.location} · {event.date}</p>}
        </div>
        <div className="flex gap-2">
          <Link to={`/events/${id}/race`}><Button variant="secondary"><Flag size={14} /> Sterowanie</Button></Link>
          <Link to={`/events/${id}/results`}><Button variant="outline"><ExternalLink size={14} /> Wyniki</Button></Link>
        </div>
      </div>}

      <Tabs value={activeTab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="categories"><Tag size={13} className="mr-1.5" />Kategorie</TabsTrigger>
          <TabsTrigger value="participants"><Users size={13} className="mr-1.5" />Uczestnicy</TabsTrigger>
          <TabsTrigger value="teams"><UsersRound size={13} className="mr-1.5" />Zespoły</TabsTrigger>
          <TabsTrigger value="checkpoints"><Flag size={13} className="mr-1.5" />Punkty kontrolne</TabsTrigger>
          <TabsTrigger value="rfid"><Settings size={13} className="mr-1.5" />Ustawienia RFID</TabsTrigger>
          <TabsTrigger value="camera"><Camera size={13} className="mr-1.5" />Audyt kamery</TabsTrigger>
          <TabsTrigger value="documents"><FileText size={13} className="mr-1.5" />Dokumenty</TabsTrigger>
          <TabsTrigger value="partners"><Handshake size={13} className="mr-1.5" />Partnerzy</TabsTrigger>
          <TabsTrigger value="settings"><Settings size={13} className="mr-1.5" />Ustawienia</TabsTrigger>
        </TabsList>

        {/* Kategorie */}
        <TabsContent value="categories">
          <div className="flex justify-end mb-3">
            <Button size="sm" onClick={() => setCatDialog(true)}><Plus size={13} /> Dodaj kategorię</Button>
          </div>
          <div className="grid gap-2">
            {categories.map(cat => (
              <Card key={cat.id}>
                <CardContent className="flex items-center justify-between py-2.5">
                  <div>
                    <span className="font-semibold text-sm text-apex-text">{cat.name}</span>
                    <span className="ml-3 text-xs text-apex-muted font-mono">{cat.slug}</span>
                    {cat.untimed && (
                      <span className="ml-3 text-[10px] font-bold uppercase tracking-widest px-1.5 py-0.5 border border-apex-border text-apex-muted">bez pomiaru</span>
                    )}
                    {cat.teamMode && (
                      <span className="max-lg:inline-block ml-3 text-[10px] font-bold uppercase tracking-widest px-1.5 py-0.5 border border-apex-border text-apex-muted">
                        {TEAM_MODE_LABEL[cat.teamMode]}
                      </span>
                    )}
                  </div>
                  {!isDesktop && <MoreMenu label={`Więcej: ${cat.name}`} className="-mr-2" items={[
                    { label: 'Edytuj', icon: Pencil, onSelect: () => openCatEdit(cat) },
                    { label: 'Usuń', icon: Trash2, danger: true, onSelect: () => deleteCat.mutate(cat.id),
                      confirm: { title: 'Usuń kategorię', text: <>Usunąć <strong>{cat.name}</strong>? Wszyscy przypisani uczestnicy zostaną usunięci.</>, action: 'Usuń' } },
                  ]} />}
                  {isDesktop && <div className="flex items-center gap-1">
                  <Button variant="ghost" size="icon" className="text-apex-text hover:text-apex-text-bright" onClick={() => openCatEdit(cat)}>
                    <Pencil size={14} />
                  </Button>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="icon" className="text-apex-text hover:text-apex-red">
                        <Trash2 size={14} />
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogTitle>Usuń kategorię</AlertDialogTitle>
                      <AlertDialogDescription>
                        Usunąć <strong>{cat.name}</strong>? Wszyscy przypisani uczestnicy zostaną usunięci.
                      </AlertDialogDescription>
                      <AlertDialogFooter>
                        <AlertDialogCancel asChild><Button variant="outline">Anuluj</Button></AlertDialogCancel>
                        <AlertDialogAction asChild>
                          <Button variant="destructive" onClick={() => deleteCat.mutate(cat.id)}>Usuń</Button>
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                  </div>}
                </CardContent>
              </Card>
            ))}
            {categories.length === 0 && (
              <div className="py-8 text-center text-apex-muted text-sm">Brak kategorii. Dodaj powyżej lub zaimportuj z CSV.</div>
            )}
          </div>
          <div className="mt-4">
            <ImportSection
              title="Importuj kategorie z CSV"
              description="CSV z kolumnami: id, name"
              example={"id,name\nbieg-5km,Bieg 5km\nnordic-walking,Nordic Walking"}
              onImport={(fd) => api.categories.importCsv(id, fd)}
              invalidateKey={['categories', id]}
            />
          </div>
        </TabsContent>

        {/* Uczestnicy */}
        <TabsContent value="participants">
          <ParticipantsTable eventId={id} categories={categories} importSection={participantsImport} />
          {isDesktop && <div className="mt-4">{participantsImport}</div>}
        </TabsContent>

        <TabsContent value="teams">
          <TeamsTab eventId={id} eventName={event.name} categories={categories} />
        </TabsContent>

        {/* Ustawienia RFID */}
        <TabsContent value="rfid">
          <div className="max-w-lg space-y-4">
            <MqttStatus />
            <RfidSettings event={event} hasFreeRelay={categories.some(c => c.teamMode === 'relay_free')} onSave={(vals) => updateEvent.mutate(vals)} saving={updateEvent.isPending} />
          </div>
        </TabsContent>

        {/* Audyt kamery — raw camera reads, detection outcome and health.
            Mirrors what ReaderDashboard does for the R700: it works with no
            race run started, because checking the camera happens BEFORE the
            race, not during it. */}
        <TabsContent value="camera">
          <VisionAudit eventId={id} />
        </TabsContent>
        {/* Punkty kontrolne */}
        <TabsContent value="checkpoints">
          <div className="space-y-4">
            <div className={isDesktop ? 'flex items-center justify-between' : 'flex flex-wrap items-center justify-between gap-3'}>
              <h2 className="font-display text-2xl uppercase tracking-wider text-apex-text-bright">
                Punkty kontrolne
              </h2>
              <div className={isDesktop ? 'flex items-center gap-2' : 'flex w-full flex-wrap gap-2 sm:w-auto [&>button]:flex-auto'}>
                {checkpoints.length > 0 && (
                  <Button size="sm" variant="outline" onClick={() => {
                    const text = checkpoints.map(cp =>
                      `${cp.name}${cp.kmMarker ? ` (km ${cp.kmMarker})` : ''}: ${volunteerLink(cp)}`
                    ).join('\n')
                    copyText(text)
                  }}>
                    <Copy size={14} /> Kopiuj wszystkie linki
                  </Button>
                )}
                <Button size="sm" onClick={() => { setEditingCp(null); setCpForm({ name: '', kmMarker: '', categoryIds: [], private: false, isNearFinish: false, isFinish: false, recordEveryPass: false }); setCpDialog(true) }}>
                  <Plus size={14} /> Dodaj punkt
                </Button>
              </div>
            </div>

            <div className="border border-apex-border bg-apex-surface">
              <button
                type="button"
                onClick={() => setShowAgentLegend(v => !v)}
                aria-expanded={showAgentLegend}
                className="w-full flex items-center gap-1.5 px-3 py-2 max-lg:min-h-11 text-xs font-bold uppercase tracking-widest text-apex-muted hover:text-apex-text-bright transition-colors"
              >
                <Info size={12} />
                Statusy RPi
                <ChevronDown size={12} className={`ml-auto transition-transform ${showAgentLegend ? 'rotate-180' : ''}`} />
              </button>
              {showAgentLegend && (
                <div className="border-t border-apex-border px-3 py-3 space-y-2.5">
                  {AGENT_STATUS_LEGEND.map(item => (
                    <div key={item.label} className="flex items-start gap-2">
                      <span className={`shrink-0 text-[10px] font-bold uppercase tracking-widest px-1.5 py-0.5 border ${item.classes}`}>
                        {item.label}
                      </span>
                      <span className="text-xs text-apex-text leading-snug">{item.desc}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {checkpoints.length > 0 && !checkpointPinData?.checkpointPin && (
              <p className="text-xs text-apex-yellow border border-apex-yellow/30 bg-apex-yellow/10 px-2 py-1.5">
                Najpierw wygeneruj PIN punktów kontrolnych w zakładce Ustawienia
              </p>
            )}

            {checkpoints.length === 0 && (
              <p className="text-sm text-apex-muted py-4">Brak punktów kontrolnych. Dodaj punkt, aby wolontariusze mogli rejestrować przejścia.</p>
            )}

            <div className="space-y-2">
              {checkpoints.map(cp => {
                const volunteerUrl = volunteerLink(cp)
                return (
                  <div key={cp.id} className={isDesktop ? 'border border-apex-border bg-apex-surface px-4 py-3 flex items-center justify-between gap-4' : 'space-y-3 border border-apex-border bg-apex-surface p-3'}>
                    <div>
                      <div className="font-semibold text-apex-text-bright">
                        {cp.name}
                        {cp.private && <span className="ml-2 text-xs font-bold px-1.5 py-0.5 bg-apex-surface-2 text-apex-muted border border-apex-border">PRYWATNY</span>}
                        {cp.isNearFinish && <span className="ml-2 text-xs font-bold px-1.5 py-0.5 bg-apex-yellow/10 text-apex-yellow border border-apex-yellow/30">BLISKO METY</span>}
                        {cp.isFinish && <span className="ml-2 text-xs font-bold px-1.5 py-0.5 bg-amber-500/10 text-amber-400 border border-amber-500/30">RĘCZNA META</span>}
                        {cp.recordEveryPass && <span className="ml-2 text-xs font-bold px-1.5 py-0.5 whitespace-nowrap bg-amber-500/10 text-amber-400 border border-amber-500/30">KAŻDE PRZEJŚCIE</span>}
                      </div>
                      <div className="text-xs text-apex-muted mt-0.5">
                        {cp.kmMarker ? `Km ${cp.kmMarker} · ` : ''}
                        {cp.categoryIds?.length
                          ? `Kategorie: ${cp.categoryIds.map(cid => categories.find(c => c.id === cid)?.name || cid).join(', ')}`
                          : 'Wszystkie kategorie'
                        }
                      </div>
                      <div className="text-xs text-apex-cyan font-mono mt-1 break-all">{volunteerUrl}</div>
                      <div className="mt-1.5">
                        <CheckpointAgentBadge agent={agentsByCheckpoint[cp.id]} />
                      </div>
                    </div>
                    {!isDesktop && (
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" className="flex-1" onClick={() => copyText(volunteerUrl)}><Copy size={15} /> Kopiuj link</Button>
                        <LinkQrButton
                          url={volunteerUrl}
                          title={cp.name}
                          subtitle={`${cp.kmMarker ? `Km ${cp.kmMarker} · ` : ''}Zeskanuj, aby otworzyć panel wolontariusza`}
                        />
                        <MoreMenu label={`Więcej: ${cp.name}`} items={[
                          { label: 'Otwórz panel wolontariusza', icon: ExternalLink, onSelect: () => window.open(volunteerUrl, '_blank', 'noopener') },
                          { label: 'Komenda RPi', icon: Terminal, onSelect: () => openRpiDialog(cp) },
                          { label: 'Edytuj', icon: Pencil, onSelect: () => openCpEdit(cp) },
                          { label: 'Usuń', icon: Trash2, danger: true, onSelect: () => deleteCheckpoint.mutate(cp.id),
                            confirm: { title: 'Usuń punkt?', text: 'Usunięcie punktu usunie też wszystkie zarejestrowane przejścia wolontariuszy.', action: 'Usuń' } },
                        ]} />
                      </div>
                    )}
                    {isDesktop && <div className="flex items-center gap-2 shrink-0">
                      <a href={volunteerUrl} target="_blank" rel="noopener noreferrer">
                        <Button size="sm" variant="outline" title="Otwórz">
                          <ExternalLink size={12} />
                        </Button>
                      </a>
                      <Button size="sm" variant="outline" onClick={() => copyText(volunteerUrl)} title="Kopiuj link">
                        <Copy size={12} />
                      </Button>
                      <LinkQrButton
                        url={volunteerUrl}
                        title={cp.name}
                        subtitle={`${cp.kmMarker ? `Km ${cp.kmMarker} · ` : ''}Zeskanuj, aby otworzyć panel wolontariusza`}
                      />
                      <Button size="sm" variant="outline" title="Komenda RPi" onClick={() => openRpiDialog(cp)}>
                        <Terminal size={12} /> Komenda RPi
                      </Button>
                      <Button size="sm" variant="outline" title="Edytuj" onClick={() => openCpEdit(cp)}>
                        <Pencil size={12} />
                      </Button>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button size="sm" variant="destructive"><Trash2 size={12} /></Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogTitle>Usuń punkt?</AlertDialogTitle>
                          <AlertDialogDescription>Usunięcie punktu usunie też wszystkie zarejestrowane przejścia wolontariuszy.</AlertDialogDescription>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Anuluj</AlertDialogCancel>
                            <AlertDialogAction onClick={() => deleteCheckpoint.mutate(cp.id)}>Usuń</AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Add/Edit checkpoint dialog */}
          <Dialog open={cpDialog} onOpenChange={setCpDialog}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{editingCp ? 'Edytuj punkt' : 'Nowy punkt kontrolny'}</DialogTitle>
              </DialogHeader>
              <DialogBody className="space-y-3">
                <label className="block">
                  <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Nazwa *</span>
                  <Input value={cpForm.name} onChange={e => setCpForm(f => ({ ...f, name: e.target.value }))} placeholder="np. Km 5 – Górka" />
                </label>
                <label className="block">
                  <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Km marker</span>
                  <Input type="number" step="0.1" value={cpForm.kmMarker} onChange={e => setCpForm(f => ({ ...f, kmMarker: e.target.value }))} placeholder="1.5" />
                </label>
                <div>
                  <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-2 block">Kategorie (puste = wszystkie)</span>
                  <div className="space-y-1">
                    {categories.map(cat => (
                      <label key={cat.id} className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={cpForm.categoryIds.includes(cat.id)}
                          onChange={e => setCpForm(f => ({
                            ...f,
                            categoryIds: e.target.checked
                              ? [...f.categoryIds, cat.id]
                              : f.categoryIds.filter(x => x !== cat.id),
                          }))}
                        />
                        {cat.name}
                      </label>
                    ))}
                  </div>
                </div>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cpForm.private}
                    onChange={e => setCpForm(f => ({ ...f, private: e.target.checked }))}
                  />
                  <span>Prywatny <span className="text-apex-muted text-xs">(widoczny tylko w panelu admina)</span></span>
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!cpForm.isFinish}
                    onChange={e => setCpForm(f => ({ ...f, isFinish: e.target.checked }))}
                  />
                  <span>Ręczna meta <span className="text-apex-muted text-xs">(wpisy wolontariusza na mecie)</span></span>
                </label>
                <label className="flex items-center gap-2 text-sm cursor-pointer whitespace-nowrap" title="Każdy wpis wolontariusza zapisany osobno — do kontroli okrążeń sztafety.">
                  <input
                    type="checkbox"
                    checked={!!cpForm.recordEveryPass}
                    onChange={e => setCpForm(f => ({ ...f, recordEveryPass: e.target.checked }))}
                  />
                  <span>Zapisuj każde przejście</span>
                </label>
                {(() => {
                  const otherNearFinish = checkpoints.find(cp => cp.isNearFinish && (!editingCp || cp.id !== editingCp.id))
                  return (
                    <>
                      <label className={`flex items-center gap-2 text-sm ${otherNearFinish ? 'opacity-50' : 'cursor-pointer'}`}>
                        <input
                          type="checkbox"
                          checked={cpForm.isNearFinish}
                          disabled={!!otherNearFinish}
                          onChange={e => setCpForm(f => ({ ...f, isNearFinish: e.target.checked }))}
                        />
                        <span>
                          Blisko mety <span className="text-apex-muted text-xs">(wyświetla zakładkę 'Blisko Mety' na stronie publicznej)</span>
                        </span>
                      </label>
                      {otherNearFinish && (
                        <p className="text-xs text-apex-muted ml-6">Punkt "{otherNearFinish.name}" jest już oznaczony jako blisko mety</p>
                      )}
                    </>
                  )
                })()}
              </DialogBody>
              <DialogFooter>
                <Button variant="outline" onClick={() => setCpDialog(false)}>Anuluj</Button>
                <Button
                  disabled={!cpForm.name}
                  onClick={() => {
                    const body = {
                      name: cpForm.name,
                      kmMarker: cpForm.kmMarker ? parseFloat(cpForm.kmMarker) : null,
                      categoryIds: cpForm.categoryIds,
                      private: cpForm.private,
                      isNearFinish: cpForm.isNearFinish,
                      isFinish: !!cpForm.isFinish,
                      recordEveryPass: !!cpForm.recordEveryPass,
                    }
                    const own = cpOpening.current
                    const onSuccess = () => { if (own === cpOpening.current) setCpDialog(false) }
                    if (editingCp) {
                      updateCheckpoint.mutate({ id: editingCp.id, ...body }, { onSuccess })
                    } else {
                      createCheckpoint.mutate(body, { onSuccess })
                    }
                  }}
                >
                  {editingCp ? 'Zapisz' : 'Utwórz'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Raspberry Pi command modal */}
          <Dialog open={!!rpiCp} onOpenChange={(open) => { if (!open) setRpiCp(null) }}>
            <DialogContent className="max-w-2xl">
              <DialogHeader>
                <DialogTitle>Komenda dla Raspberry Pi — {rpiCp?.name}</DialogTitle>
              </DialogHeader>
              <DialogBody className="space-y-3">
                <label className="block">
                  <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">IP czytnika</span>
                  <Input value={rpiReaderIp} onChange={e => setRpiReaderIp(e.target.value)} placeholder={RPI_READER_IP_DEFAULT} />
                </label>
                <label className="block">
                  <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">MQTT host (IP Raspberry na kablu do czytnika)</span>
                  <Input value={rpiMqttHost} onChange={e => setRpiMqttHost(e.target.value)} placeholder={RPI_MQTT_HOST_DEFAULT} />
                </label>
                <label className="block">
                  <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Login czytnika</span>
                  <Input value={rpiReaderUser} onChange={e => setRpiReaderUser(e.target.value)} placeholder={RPI_READER_USER_DEFAULT} />
                </label>
                <label className="block">
                  <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Hasło czytnika</span>
                  <div className="flex items-center gap-2">
                    <Input
                      type={rpiPasswordVisible ? 'text' : 'password'}
                      value={rpiReaderPassword}
                      onChange={e => setRpiReaderPassword(e.target.value)}
                      placeholder="impinj"
                      className="flex-1"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      title={rpiPasswordVisible ? 'Ukryj hasło' : 'Pokaż hasło'}
                      onClick={() => setRpiPasswordVisible(v => !v)}
                    >
                      {rpiPasswordVisible ? <EyeOff size={14} /> : <Eye size={14} />}
                    </Button>
                  </div>
                </label>
                <p className="text-xs text-apex-muted">
                  Domyślnie root/impinj — zmień jeśli czytnik ma inne dane logowania (te same co do web-UI czytnika https://IP).
                </p>

                {!checkpointPinData?.checkpointPin && (
                  <p className="text-xs text-apex-yellow border border-apex-yellow/30 bg-apex-yellow/10 px-2 py-1.5">
                    Najpierw wygeneruj PIN punktów kontrolnych w zakładce Ustawienia
                  </p>
                )}

                {rpiCp && (
                  <pre className="border border-apex-border bg-apex-surface-2 text-apex-text-bright font-mono text-xs p-3 whitespace-pre-wrap break-all">
                    {buildRpiCommand({
                      eventId: id,
                      checkpointId: rpiCp.id,
                      pin: checkpointPinData?.checkpointPin,
                      readerIp: rpiReaderIp,
                      mqttHost: rpiMqttHost,
                      readerUser: rpiReaderUser,
                      readerPassword: rpiReaderPassword,
                    })}
                  </pre>
                )}

                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    const copied = await copyText(buildRpiCommand({
                      eventId: id,
                      checkpointId: rpiCp?.id,
                      pin: checkpointPinData?.checkpointPin,
                      readerIp: rpiReaderIp,
                      mqttHost: rpiMqttHost,
                      readerUser: rpiReaderUser,
                      readerPassword: rpiReaderPassword,
                    }))
                    if (!copied) return
                    setRpiCopied(true)
                    setTimeout(() => setRpiCopied(false), 1500)
                  }}
                >
                  <Copy size={14} /> {rpiCopied ? 'Skopiowano' : 'Kopiuj'}
                </Button>

                <p className="text-xs text-apex-muted">
                  Wklej na Raspberry Pi (po SSH). Agent wystartuje od razu skonfigurowany, w trybie „uzbrojony — czeka na start biegu". IP czytnika i MQTT host zmień tylko jeśli masz inny sprzęt.
                </p>
              </DialogBody>
              <DialogFooter>
                <Button variant="outline" onClick={() => setRpiCp(null)}>Zamknij</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </TabsContent>
        {/* Dokumenty */}
        <TabsContent value="documents">
          <DocumentsManager eventId={id} />
        </TabsContent>
        {/* Partnerzy */}
        <TabsContent value="partners">
          <PartnersManager eventId={id} />
        </TabsContent>
        {/* Ustawienia */}
        <TabsContent value="settings">
          <EventSettings eventId={id} event={event} updateEvent={updateEvent} />
        </TabsContent>
      </Tabs>

      {/* Dialog dodawania/edycji kategorii */}
      <Dialog open={catDialog} onOpenChange={o => { if (!o) closeCatDialog(); else setCatDialog(true) }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editingCat ? 'Edytuj kategorię' : 'Dodaj kategorię'}</DialogTitle></DialogHeader>
          <DialogBody className="space-y-3">
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Nazwa *</span>
              <Input
                value={catForm.name}
                onChange={e => {
                  const name = e.target.value
                  setCatForm(f => {
                    const newSlug = (slugManuallyEdited || editingCat) ? f.slug : toUniqueSlug(name, editingCat?.id)
                    if (!slugManuallyEdited && !editingCat) setSlugError('')
                    return { ...f, name, slug: newSlug }
                  })
                }}
                placeholder="Bieg 5km"
              />
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">ID (slug) *</span>
              <Input
                value={catForm.slug}
                onChange={e => {
                  const slug = e.target.value
                  setSlugManuallyEdited(true)
                  setCatForm(f => ({ ...f, slug }))
                  setSlugError(isSlugTaken(slug, editingCat?.id) ? 'Kategoria z tym ID już istnieje' : '')
                }}
                placeholder="bieg-5km"
                className={slugError ? 'border-apex-red focus-visible:ring-apex-red' : ''}
              />
              {slugError
                ? <p className="text-xs text-apex-red mt-1">{slugError}</p>
                : <p className="text-xs text-apex-muted mt-1">Używane w imporcie CSV. Małe litery, bez spacji.</p>
              }
            </label>
            <label className="flex items-start gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={!!catForm.untimed}
                onChange={e => setCatForm(f => ({ ...f, untimed: e.target.checked }))}
                className="mt-0.5"
              />
              <span>
                <span className="text-xs font-bold uppercase tracking-widest text-apex-muted block">Bez pomiaru czasu</span>
                <span className="text-xs text-apex-muted">Kategoria nie będzie pokazywana w publicznych wynikach (np. bieg dzieci).</span>
              </span>
            </label>
            <div>
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Drużyny</span>
              <Select value={catForm.teamMode} onValueChange={v => setCatForm(f => ({ ...f, teamMode: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Bieg indywidualny</SelectItem>
                  <SelectItem value="relay_free">{TEAM_MODE_LABEL.relay_free}</SelectItem>
                  <SelectItem value="relay">{TEAM_MODE_LABEL.relay}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {catForm.teamMode === 'relay_free' && (
              <label className="block">
                <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Liczba okrążeń</span>
                <Input type="number" min="1" value={catForm.teamLapCount} placeholder="bez limitu"
                  onChange={e => setCatForm(f => ({ ...f, teamLapCount: e.target.value }))} />
              </label>
            )}
            {catForm.teamMode === 'relay_free' && (
              <label className="block">
                <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Długość pętli (m)</span>
                <Input type="number" min="1" step="1" value={catForm.teamLapMeters} placeholder="—"
                  onChange={e => setCatForm(f => ({ ...f, teamLapMeters: e.target.value }))} />
              </label>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCatDialog(false)}>Anuluj</Button>
            <Button
              disabled={!catForm.name || !catForm.slug || !!slugError || createCat.isPending || updateCat.isPending}
              onClick={() => {
                const { teamMode, teamLapCount, teamLapMeters, ...rest } = catForm
                const body = {
                  ...rest,
                  teamMode: teamMode === 'none' ? null : teamMode,
                  teamLapCount: teamMode === 'relay_free' && teamLapCount !== '' ? Number(teamLapCount) : null,
                  teamLapMeters: teamMode === 'relay_free' && teamLapMeters !== '' ? Number(teamLapMeters) : null,
                }
                if (editingCat) {
                  updateCat.mutate({ id: editingCat.id, ...body })
                } else {
                  createCat.mutate(body)
                }
              }}
            >
              {editingCat ? 'Zapisz' : 'Dodaj kategorię'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function ReaderStatusRow({ role, label }) {
  const { data, error } = useQuery({
    queryKey: ['reader-status', role],
    queryFn: () => api.reader.status(role),
    refetchInterval: 10000,
    retry: false,
  })
  if (error?.message?.includes('not configured')) return null

  const reachable = !error && !!data
  const mqttConn = data?.mqttBrokerConnectionStatus
  const scanning = data?.status === 'running' || data?.status === 'starting'

  return (
    <div className="flex items-start gap-3">
      <span className={`w-2 h-2 rounded-full shrink-0 mt-1 ${
        error ? 'bg-apex-red' : !data ? 'bg-stone-300' : 'bg-apex-yellow'
      }`} />
      <div>
        <span className="text-apex-muted">{label}: </span>
        {!data && !error && <span className="text-apex-muted">Sprawdzanie...</span>}
        {error && <span className="text-apex-red font-medium">Niedostępny</span>}
        {reachable && (
          <span className={mqttConn === 'connected' ? 'text-apex-yellow font-medium' : 'text-amber-600 font-medium'}>
            {mqttConn === 'connected' ? 'MQTT połączony' : mqttConn ? `MQTT: ${mqttConn}` : 'MQTT: brak danych'}
          </span>
        )}
        {reachable && scanning && <span className="ml-2 text-xs text-apex-yellow">· skanowanie aktywne</span>}
      </div>
    </div>
  )
}

function MqttStatus() {
  const [connected, setConnected] = useState(null)
  const { data: statusData } = useQuery({ queryKey: ['rfid-status'], queryFn: () => api.rfid.status() })
  const { data: readerConfig } = useQuery({ queryKey: ['reader-config'], queryFn: () => api.reader.getConfig() })
  useEffect(() => { if (statusData != null) setConnected(statusData.connected) }, [statusData])
  useWsEvent('rfid:status', (payload) => setConnected(payload.connected))

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <CardTitle>Infrastruktura RFID</CardTitle>
          <Link to="/reader" className="text-xs font-bold uppercase tracking-widest text-apex-muted hover:text-apex-muted border border-apex-border hover:border-apex-border-bright px-2 py-1 transition-colors max-lg:flex max-lg:min-h-11 max-lg:shrink-0 max-lg:items-center">
            Diagnostyka →
          </Link>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex items-center gap-3">
          <span className={`w-2 h-2 rounded-full shrink-0 ${connected === null ? 'bg-stone-300' : connected ? 'bg-apex-yellow' : 'bg-apex-red'}`} />
          <span className="text-apex-muted">
            {connected === null ? 'Sprawdzanie...' : connected ? 'Broker Mosquitto połączony' : 'Brak połączenia z brokerem'}
          </span>
        </div>
        {connected === false && (
          <p className="text-xs text-apex-red border-t border-stone-100 pt-2">
            Sprawdź czy Mosquitto jest uruchomiony:{' '}
            <code className="font-mono">/opt/homebrew/sbin/mosquitto -c mosquitto/config/mosquitto.conf</code>
          </p>
        )}
        {readerConfig?.mainIp && (
          <div className="border-t border-stone-100 pt-2 space-y-1.5">
            <ReaderStatusRow role="main" label="Czytnik główny" />
            {readerConfig.finishIp && <ReaderStatusRow role="finish" label="Czytnik mety" />}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

// Live status of a Raspberry-Pi checkpoint agent bound to this checkpoint.
// `agent` is the matching row from GET /events/:eventId/checkpoint-agents
// (or undefined if no agent has ever reported in for this checkpoint).
// lastSeenAt older than 60s overrides status with an OFFLINE badge — a
// backend-reported 'listening' state is meaningless if the heartbeat stopped.
function CheckpointAgentBadge({ agent }) {
  if (!agent) {
    return (
      <span className="text-[10px] font-bold uppercase tracking-widest px-1.5 py-0.5 border border-apex-border text-apex-dim">
        Brak agenta RPi
      </span>
    )
  }

  const lastSeenMs = agent.lastSeenAt ? Date.now() - new Date(agent.lastSeenAt).getTime() : Infinity
  const isOffline = lastSeenMs > 60000

  let label = 'RPi: skonfigurowany'
  let classes = 'border-apex-border bg-apex-surface-2 text-apex-muted'
  if (isOffline) {
    label = 'RPi OFFLINE'
    classes = 'border-apex-red/40 bg-apex-red-dim/40 text-apex-red'
  } else if (agent.status === 'armed_waiting') {
    label = 'RPi: uzbrojony — czeka na start'
    classes = 'border-apex-cyan/40 bg-apex-cyan-dim/40 text-apex-cyan'
  } else if (agent.status === 'listening') {
    label = 'RPi: nasłuchuje'
    classes = 'border-green-700 bg-green-950/30 text-green-400'
  }

  const lastSeenLabel = agent.lastSeenAt
    ? `widziano ${Math.round(lastSeenMs / 1000)}s temu`
    : 'nigdy nie widziano'

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={`text-[10px] font-bold uppercase tracking-widest px-1.5 py-0.5 border ${classes}`}>
        {label}
      </span>
      <span className="text-[10px] text-apex-muted font-mono">
        {lastSeenLabel} · odczyty: {agent.readsTotal ?? 0} · kolejka: {agent.queuePending ?? 0}
      </span>
    </div>
  )
}

function DocumentsManager({ eventId }) {
  const isDesktop = useIsDesktop()
  const qc = useQueryClient()
  const [addOpen, setAddOpen] = useState(false)
  const [form, setForm] = useState({ name: '', type: 'acknowledge', url: '', requiredFor: 'all', sortOrder: 0 })
  const [editingId, setEditingId] = useState(null)

  const { data: documents = [] } = useQuery({
    queryKey: ['documents', eventId],
    queryFn: () => api.documents.list(eventId),
  })

  const opening = useOpening(addOpen && (editingId ?? 'new'))
  const createDoc = useMutation({
    mutationFn: (body) => api.documents.create(eventId, body),
    onMutate: () => opening.current,
    onSuccess: (_, __, own) => { qc.invalidateQueries({ queryKey: ['documents', eventId] }); if (own === opening.current) closeDialog() },
  })

  const updateDoc = useMutation({
    mutationFn: ({ id, ...body }) => api.documents.update(id, body),
    onMutate: () => opening.current,
    onSuccess: (_, __, own) => { qc.invalidateQueries({ queryKey: ['documents', eventId] }); if (own === opening.current) closeDialog() },
  })

  const deleteDoc = useMutation({
    mutationFn: api.documents.delete,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents', eventId] }),
  })

  const closeDialog = () => {
    setAddOpen(false)
    setEditingId(null)
    setForm({ name: '', type: 'acknowledge', url: '', requiredFor: 'all', sortOrder: 0 })
  }

  const openEdit = (doc) => {
    setEditingId(doc.id)
    setForm({ name: doc.name, type: doc.type, url: doc.url || '', requiredFor: doc.requiredFor || 'all', sortOrder: doc.sortOrder ?? 0 })
    setAddOpen(true)
  }

  const handleSubmit = () => {
    const body = { ...form, sortOrder: parseInt(form.sortOrder) || 0, url: form.url || null }
    if (editingId) {
      updateDoc.mutate({ id: editingId, ...body })
    } else {
      createDoc.mutate(body)
    }
  }

  const TYPE_LABELS = { acknowledge: 'Do akceptacji', provide: 'Do dostarczenia', info: 'Info (link)' }
  const FOR_LABELS = { all: 'Wszyscy', minors: 'Niepełnoletni' }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-2xl uppercase tracking-wider text-apex-text-bright">Dokumenty</h2>
        <Button size="sm" onClick={() => { setEditingId(null); setForm({ name: '', type: 'acknowledge', url: '', requiredFor: 'all', sortOrder: 0 }); setAddOpen(true) }}>
          <Plus size={13} /> Dodaj dokument
        </Button>
      </div>

      {documents.length === 0 && (
        <p className="text-sm text-apex-muted py-4">Brak dokumentów. Dodaj dokumenty wymagane od uczestników.</p>
      )}

      {!isDesktop && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {documents.map(doc => (
            <li key={doc.id} className="flex min-w-0 items-start gap-2 border border-apex-border bg-apex-surface py-2 pl-3 pr-1">
              <div className="min-w-0 flex-1 space-y-1 py-1 text-sm text-apex-text">
                <div className="break-words text-base font-semibold text-apex-text-bright">{doc.name}</div>
                <div>{TYPE_LABELS[doc.type] || doc.type} · {FOR_LABELS[doc.requiredFor] || doc.requiredFor} · kolejność {doc.sortOrder}</div>
                {doc.url && <a href={doc.url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center break-all font-mono text-apex-cyan">{doc.url}</a>}
              </div>
              <MoreMenu label={`Więcej: ${doc.name}`} items={[
                { label: 'Edytuj', icon: Pencil, onSelect: () => openEdit(doc) },
                { label: 'Usuń', icon: Trash2, danger: true, onSelect: () => deleteDoc.mutate(doc.id),
                  confirm: { title: 'Usuń dokument', text: <>Usunąć <strong>{doc.name}</strong>?</>, action: 'Usuń' } },
              ]} />
            </li>
          ))}
        </ul>
      )}
      {isDesktop && <div className="border border-apex-border bg-apex-surface overflow-x-auto">
        {documents.length > 0 && (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-apex-border bg-apex-surface-2">
                {['Nazwa', 'Typ', 'URL', 'Wymagany dla', 'Kolejność', ''].map(h => (
                  <th key={h} className="text-left px-3 py-2 text-xs font-bold uppercase tracking-wider text-apex-muted whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-apex-border">
              {documents.map(doc => (
                <tr key={doc.id} className="hover:bg-apex-surface-2 group">
                  <td className="px-3 py-2 text-apex-text-bright">{doc.name}</td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="text-xs">{TYPE_LABELS[doc.type] || doc.type}</Badge>
                  </td>
                  <td className="px-3 py-2 max-w-48 truncate">
                    {doc.url ? (
                      <a href={doc.url} target="_blank" rel="noopener noreferrer" className="text-apex-cyan hover:underline text-xs font-mono">{doc.url}</a>
                    ) : (
                      <span className="text-apex-muted">—</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs">{FOR_LABELS[doc.requiredFor] || doc.requiredFor}</td>
                  <td className="px-3 py-2 text-xs font-mono">{doc.sortOrder}</td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="icon" className="text-apex-text hover:text-apex-text-bright" onClick={() => openEdit(doc)}>
                        <Pencil size={13} />
                      </Button>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button variant="ghost" size="icon" className="text-apex-text hover:text-apex-red">
                            <Trash2 size={13} />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogTitle>Usuń dokument</AlertDialogTitle>
                          <AlertDialogDescription>Usunąć <strong>{doc.name}</strong>?</AlertDialogDescription>
                          <AlertDialogFooter>
                            <AlertDialogCancel asChild><Button variant="outline">Anuluj</Button></AlertDialogCancel>
                            <AlertDialogAction asChild>
                              <Button variant="destructive" onClick={() => deleteDoc.mutate(doc.id)}>Usuń</Button>
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>}

      {/* Add/Edit dialog */}
      <Dialog open={addOpen} onOpenChange={o => { if (!o) closeDialog(); else setAddOpen(true) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edytuj dokument' : 'Dodaj dokument'}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Nazwa *</span>
              <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Regulamin zawodów" />
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Typ *</span>
              <select
                className="h-9 w-full border border-apex-border-mid bg-apex-surface px-3 text-sm text-apex-text rounded-none"
                value={form.type}
                onChange={e => setForm(f => ({ ...f, type: e.target.value }))}
              >
                <option value="acknowledge">Do akceptacji</option>
                <option value="provide">Do dostarczenia</option>
                <option value="info">Info (link)</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">URL</span>
              <Input value={form.url} onChange={e => setForm(f => ({ ...f, url: e.target.value }))} placeholder="https://..." />
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Wymagany dla</span>
              <select
                className="h-9 w-full border border-apex-border-mid bg-apex-surface px-3 text-sm text-apex-text rounded-none"
                value={form.requiredFor}
                onChange={e => setForm(f => ({ ...f, requiredFor: e.target.value }))}
              >
                <option value="all">Wszyscy</option>
                <option value="minors">Niepełnoletni</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Kolejność</span>
              <Input type="number" value={form.sortOrder} onChange={e => setForm(f => ({ ...f, sortOrder: e.target.value }))} />
            </label>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Anuluj</Button>
            <Button
              disabled={!form.name || createDoc.isPending || updateDoc.isPending}
              onClick={handleSubmit}
            >
              {editingId ? 'Zapisz' : 'Dodaj'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function PartnerNote({ value, onCommit }) {
  const [text, setText] = useState(value)
  return (
    <Input
      className="mt-1.5 h-8 text-xs"
      value={text}
      placeholder="Notatka"
      onChange={e => setText(e.target.value)}
      onBlur={() => { if (text !== value) onCommit(text.trim()) }}
      onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
    />
  )
}

function PartnersManager({ eventId }) {
  const isDesktop = useIsDesktop()
  const qc = useQueryClient()
  const [addOpen, setAddOpen] = useState(false)
  const [form, setForm] = useState({ name: '', website_url: '', sort_order: 0 })
  const [editingId, setEditingId] = useState(null)
  const fileRef = useRef() // the one file field behind „Zmień logo” in the phone and tablet menu
  const logoFor = useRef(null)

  const { data: partners = [] } = useQuery({
    queryKey: ['partners', eventId],
    queryFn: () => api.partners.list(eventId),
  })

  const opening = useOpening(addOpen && (editingId ?? 'new'))
  const createPartner = useMutation({
    mutationFn: (body) => api.partners.create(eventId, body),
    onMutate: () => opening.current,
    onSuccess: (_, __, own) => { qc.invalidateQueries({ queryKey: ['partners', eventId] }); if (own === opening.current) closeDialog() },
  })

  const updatePartner = useMutation({
    mutationFn: ({ id, ...body }) => api.partners.update(id, body),
    onMutate: () => opening.current,
    onSuccess: (_, __, own) => { qc.invalidateQueries({ queryKey: ['partners', eventId] }); if (own === opening.current) closeDialog() },
  })

  const [logoErrors, setLogoErrors] = useState({})
  const [patchErrors, setPatchErrors] = useState({})
  const [deleteErrors, setDeleteErrors] = useState({})

  const deletePartner = useMutation({
    mutationFn: api.partners.delete,
    onMutate: (id) => setDeleteErrors(e => ({ ...e, [id]: null })),
    onError: (err, id) => setDeleteErrors(e => ({ ...e, [id]: err.message })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['partners', eventId] }),
  })

  const patchPartner = useMutation({
    mutationFn: ({ id, ...body }) => api.partners.update(id, body),
    onMutate: async ({ id, ...body }) => {
      await qc.cancelQueries({ queryKey: ['partners', eventId] })
      const prev = qc.getQueryData(['partners', eventId])
      qc.setQueryData(['partners', eventId], (old = []) => old.map(x => x.id === id ? { ...x, ...body } : x))
      setPatchErrors(e => ({ ...e, [id]: null }))
      return { prev }
    },
    onError: (err, vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['partners', eventId], ctx.prev)
      setPatchErrors(e => ({ ...e, [vars.id]: err.message }))
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['partners', eventId] }),
  })

  const uploadLogo = useMutation({
    mutationFn: ({ id, file }) => {
      const fd = new FormData()
      fd.append('file', file)
      return api.partners.uploadLogo(id, fd)
    },
    onMutate: ({ id }) => setLogoErrors(e => ({ ...e, [id]: null })),
    onError: (err, { id }) => setLogoErrors(e => ({ ...e, [id]: err.message })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['partners', eventId] }),
  })

  const deleteLogo = useMutation({
    mutationFn: api.partners.deleteLogo,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['partners', eventId] }),
  })

  const closeDialog = () => {
    setAddOpen(false)
    setEditingId(null)
    setForm({ name: '', website_url: '', sort_order: 0 })
  }

  const openEdit = (p) => {
    setEditingId(p.id)
    setForm({ name: p.name, website_url: p.website_url || '', sort_order: p.sort_order ?? 0 })
    setAddOpen(true)
  }

  const handleSubmit = () => {
    const body = { name: form.name, website_url: form.website_url || null, sort_order: parseInt(form.sort_order) || 0 }
    if (editingId) {
      updatePartner.mutate({ id: editingId, ...body })
    } else {
      createPartner.mutate(body)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-2xl uppercase tracking-wider text-apex-text-bright">Partnerzy</h2>
        <Button size="sm" onClick={() => { setEditingId(null); setForm({ name: '', website_url: '', sort_order: 0 }); setAddOpen(true) }}>
          <Plus size={13} /> Dodaj partnera
        </Button>
      </div>

      {partners.length === 0 && (
        <p className="text-sm text-apex-muted py-4">Brak partnerów. Dodaj partnerów i ich logotypy — będą widoczne na stronie wydarzenia i wynikach.</p>
      )}

      <div className={isDesktop ? 'grid gap-3' : 'grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2'}>
        {partners.map(p => (
          <div key={p.id} className={isDesktop ? 'border border-apex-border bg-apex-surface p-4 flex items-center gap-4 group hover:bg-apex-surface-2' : 'flex min-w-0 items-start gap-3 border border-apex-border bg-apex-surface p-3'}>
            <div className="shrink-0 w-24">
            {/* Logo */}
            <div
              className={`w-24 h-16 border bg-apex-bg flex items-center justify-center overflow-hidden relative transition-colors ${
                p._dragging ? 'border-apex-yellow border-dashed' : 'border-apex-border'
              }`}
              onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('border-apex-yellow', 'border-dashed'); e.currentTarget.classList.remove('border-apex-border') }}
              onDragLeave={(e) => { e.currentTarget.classList.remove('border-apex-yellow', 'border-dashed'); e.currentTarget.classList.add('border-apex-border') }}
              onDrop={(e) => {
                e.preventDefault()
                e.currentTarget.classList.remove('border-apex-yellow', 'border-dashed')
                e.currentTarget.classList.add('border-apex-border')
                const file = e.dataTransfer.files[0]
                if (file && file.type.startsWith('image/')) uploadLogo.mutate({ id: p.id, file })
              }}
            >
              {p.logo_url && !isDesktop ? (
                <img src={p.logo_url} alt={p.name} className="max-w-full max-h-full object-contain" />
              ) : p.logo_url ? (
                <>
                  <img src={p.logo_url} alt={p.name} className="max-w-full max-h-full object-contain" />
                  <button
                    onClick={() => deleteLogo.mutate(p.id)}
                    className="absolute top-0.5 right-0.5 bg-apex-bg/80 text-apex-muted hover:text-apex-red p-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
                    title="Usuń logo"
                  >
                    <X size={12} />
                  </button>
                </>
              ) : (
                <label className="cursor-pointer text-center w-full h-full flex flex-col items-center justify-center hover:text-apex-yellow transition-colors text-apex-muted">
                  <Upload size={16} />
                  <span className="text-[9px] mt-0.5 uppercase tracking-wide">Logo</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files[0]) uploadLogo.mutate({ id: p.id, file: e.target.files[0] })
                    }}
                  />
                </label>
              )}
            </div>
            {logoErrors[p.id] && <p className="text-[11px] text-apex-red mt-1 leading-tight">{logoErrors[p.id]}</p>}
            </div>

            {/* Info */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm text-apex-text-bright max-lg:min-w-0 max-lg:break-words max-lg:text-base">{p.name}</span>
                {p.is_public === false && (
                  <span className="border border-apex-border text-apex-muted text-[10px] uppercase tracking-wide px-1.5 py-0.5 whitespace-nowrap">Ukryty</span>
                )}
              </div>
              {p.website_url && (
                <a href={p.website_url} target="_blank" rel="noopener" className="text-xs text-apex-cyan hover:underline font-mono truncate block max-lg:py-3 max-lg:text-sm">{p.website_url}</a>
              )}
              <div className="text-[10px] text-apex-muted font-mono mt-0.5">kolejność: {p.sort_order}</div>
              <PartnerNote
                key={`${p.id}:${p.note ?? ''}`}
                value={p.note ?? ''}
                onCommit={(note) => patchPartner.mutate({ id: p.id, note: note || null })}
              />
              <label className="inline-flex items-center gap-2 mt-2 text-xs text-apex-text cursor-pointer whitespace-nowrap max-lg:min-h-11 max-lg:text-sm">
                <input
                  type="checkbox"
                  checked={p.is_public !== false}
                  onChange={(e) => patchPartner.mutate({ id: p.id, is_public: e.target.checked })}
                />
                Publiczny
              </label>
              {patchErrors[p.id] && <p className="text-[11px] text-apex-red mt-1">{patchErrors[p.id]}</p>}
              {deleteErrors[p.id] && <p className="text-[11px] text-apex-red mt-1">{deleteErrors[p.id]}</p>}
            </div>

            {/* Replace logo when one exists */}
            {isDesktop && p.logo_url && (
              <label className="shrink-0 cursor-pointer">
                <Button variant="ghost" size="sm" className="text-apex-muted hover:text-apex-text-bright pointer-events-none">
                  <Upload size={13} />
                </Button>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files[0]) uploadLogo.mutate({ id: p.id, file: e.target.files[0] })
                  }}
                />
              </label>
            )}

            {/* Actions */}
            {!isDesktop && <MoreMenu label={`Więcej: ${p.name}`} className="-mr-2 -mt-1" items={[
              { label: 'Edytuj', icon: Pencil, onSelect: () => openEdit(p) },
              p.logo_url && { label: 'Zmień logo', icon: Upload, onSelect: () => { logoFor.current = p.id; fileRef.current.click() } },
              p.logo_url && { label: 'Usuń logo', icon: X, danger: true, onSelect: () => deleteLogo.mutate(p.id) },
              { label: 'Usuń partnera', icon: Trash2, danger: true, onSelect: () => deletePartner.mutate(p.id),
                confirm: { title: 'Usuń partnera', text: <>Usunąć <strong>{p.name}</strong> i logo?</>, action: 'Usuń' } },
            ]} />}
            {isDesktop && <div className="flex items-center gap-1 shrink-0">
              <Button variant="ghost" size="icon" className="text-apex-text hover:text-apex-text-bright" onClick={() => openEdit(p)}>
                <Pencil size={13} />
              </Button>
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button variant="ghost" size="icon" className="text-apex-text hover:text-apex-red">
                    <Trash2 size={13} />
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogTitle>Usuń partnera</AlertDialogTitle>
                  <AlertDialogDescription>Usunąć <strong>{p.name}</strong> i logo?</AlertDialogDescription>
                  <AlertDialogFooter>
                    <AlertDialogCancel asChild><Button variant="outline">Anuluj</Button></AlertDialogCancel>
                    <AlertDialogAction asChild>
                      <Button variant="destructive" onClick={() => deletePartner.mutate(p.id)}>Usuń</Button>
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </div>}
          </div>
        ))}
      </div>
      {!isDesktop && (
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={e => {
            const file = e.target.files[0]
            e.target.value = ''
            if (file) uploadLogo.mutate({ id: logoFor.current, file })
          }}
        />
      )}

      {/* Add/Edit dialog */}
      <Dialog open={addOpen} onOpenChange={o => { if (!o) closeDialog(); else setAddOpen(true) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edytuj partnera' : 'Dodaj partnera'}</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Nazwa *</span>
              <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="Nazwa partnera" />
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Strona www</span>
              <Input value={form.website_url} onChange={e => setForm(f => ({ ...f, website_url: e.target.value }))} placeholder="https://..." />
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Kolejność</span>
              <Input type="number" value={form.sort_order} onChange={e => setForm(f => ({ ...f, sort_order: e.target.value }))} />
            </label>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog}>Anuluj</Button>
            <Button
              disabled={!form.name || createPartner.isPending || updatePartner.isPending}
              onClick={handleSubmit}
            >
              {editingId ? 'Zapisz' : 'Dodaj'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function EventSettings({ eventId, event, updateEvent }) {
  const qc = useQueryClient()
  const [slug, setSlug] = useState(event.slug || '')
  const [slugError, setSlugError] = useState('')
  const [syncing, setSyncing] = useState(false)

  const validateSlug = (val) => /^[a-z0-9-]*$/.test(val)

  const { data: pinData, isLoading: pinLoading } = useQuery({
    queryKey: ['checkin-pin', eventId],
    queryFn: () => api.secrets.getCheckinPin(eventId),
  })

  const regenPin = useMutation({
    mutationFn: () => api.secrets.generateCheckinPin(eventId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['checkin-pin', eventId] }),
  })

  const { data: checkpointPinData, isLoading: checkpointPinLoading } = useQuery({
    queryKey: ['checkpointPin', eventId],
    queryFn: () => api.secrets.getCheckpointPin(eventId),
  })

  const regenCheckpointPin = useMutation({
    mutationFn: () => api.secrets.generateCheckpointPin(eventId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['checkpointPin', eventId] }),
  })

  const handleSlugSave = () => {
    if (!validateSlug(slug)) {
      setSlugError('Tylko małe litery, cyfry i myślniki')
      return
    }
    setSlugError('')
    updateEvent.mutate({ slug })
  }

  const handlePullCheckins = async () => {
    setSyncing(true)
    try {
      await api.checkinSync.pullNow(eventId)
      qc.invalidateQueries({ queryKey: ['participants', eventId] })
    } finally {
      setSyncing(false)
    }
  }

  return (
    <div className="max-w-lg space-y-6">
      {/* Visibility */}
      <Card>
        <CardHeader><CardTitle>Widoczność na leszy.run</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-3">
            <Button
              variant={event.visibility === 'public' ? 'default' : 'outline'}
              size="sm"
              onClick={() => updateEvent.mutate({ visibility: event.visibility === 'public' ? 'private' : 'public' })}
              disabled={updateEvent.isPending || event.visibility === 'unlisted'}
            >
              {event.visibility === 'public' ? <Eye size={14} className="mr-1.5" /> : <EyeOff size={14} className="mr-1.5" />}
              {event.visibility === 'public' ? 'Publiczne' : event.visibility === 'unlisted' ? 'Tylko przez link' : 'Prywatne'}
            </Button>
            <span className="text-xs text-apex-muted">
              {event.visibility === 'public'
                ? 'Wydarzenie widoczne na stronie publicznej leszy.run'
                : event.visibility === 'unlisted'
                  ? 'Poza listami — strona działa pod swoim adresem; zmienia organizator'
                  : 'Wydarzenie ukryte — widoczne tylko w panelu admina'}
            </span>
          </div>
        </CardContent>
      </Card>

      {/* Slug */}
      <Card>
        <CardHeader><CardTitle>Slug wydarzenia</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <Input
            value={slug}
            onChange={e => {
              const val = e.target.value.toLowerCase()
              setSlug(val)
              if (!validateSlug(val)) setSlugError('Tylko małe litery, cyfry i myślniki')
              else setSlugError('')
            }}
            onBlur={handleSlugSave}
            onKeyDown={e => { if (e.key === 'Enter') handleSlugSave() }}
            placeholder="moj-wyscig-2026"
          />
          {slugError && <p className="text-xs text-apex-red">{slugError}</p>}
          <p className="text-xs text-apex-muted font-mono">leszy.run/events/{slug || '...'}</p>
        </CardContent>
      </Card>

      {/* Check-in PIN */}
      <Card>
        <CardHeader><CardTitle>PIN check-in</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {pinLoading ? (
            <p className="text-sm text-apex-muted">Ładowanie...</p>
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-3xl font-mono font-bold text-apex-text-bright tracking-[0.3em]">
                {pinData?.checkinPin || '—'}
              </span>
              {pinData?.checkinPin && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => copyText(pinData.checkinPin)}
                  title="Kopiuj PIN"
                >
                  <ClipboardCopy size={14} />
                </Button>
              )}
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => regenPin.mutate()}
            disabled={regenPin.isPending}
          >
            <RefreshCw size={13} className={regenPin.isPending ? 'animate-spin' : ''} />
            Regeneruj PIN
          </Button>
          {event?.slug && (
            <div className="pt-2 border-t border-apex-border">
              <p className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1">Link do skanowania QR</p>
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono text-apex-cyan break-all">https://leszy.run/events/{event.slug}/admin/checkin</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => copyText(`https://leszy.run/events/${event.slug}/admin/checkin`)}
                  title="Kopiuj link"
                >
                  <Copy size={13} />
                </Button>
                <LinkQrButton
                  url={`https://leszy.run/events/${event.slug}/admin/checkin`}
                  title="Check-in (admin)"
                  subtitle="Zeskanuj, aby otworzyć check-in zawodników"
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Checkpoint PIN */}
      <Card>
        <CardHeader><CardTitle>PIN punktów kontrolnych</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {checkpointPinLoading ? (
            <p className="text-sm text-apex-muted">Ładowanie...</p>
          ) : (
            <div className="flex items-center gap-3">
              <span className="text-3xl font-mono font-bold text-apex-text-bright tracking-[0.3em]">
                {checkpointPinData?.checkpointPin || '—'}
              </span>
              {checkpointPinData?.checkpointPin && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => copyText(checkpointPinData.checkpointPin)}
                  title="Kopiuj PIN"
                >
                  <ClipboardCopy size={14} />
                </Button>
              )}
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => regenCheckpointPin.mutate()}
            disabled={regenCheckpointPin.isPending}
          >
            <RefreshCw size={13} className={regenCheckpointPin.isPending ? 'animate-spin' : ''} />
            Regeneruj PIN
          </Button>
          {regenCheckpointPin.isError && (
            <p className="text-xs text-apex-red">{regenCheckpointPin.error?.message || 'Nie udało się wygenerować PIN-u'}</p>
          )}
          <p className="text-xs text-apex-muted">
            Dla urządzeń RFID na punktach kontrolnych (checkpoint-agent). Nie udostępniaj uczestnikom.
          </p>
        </CardContent>
      </Card>

      {/* Sync checkins */}
      <Card>
        <CardHeader><CardTitle>Synchronizacja check-inów</CardTitle></CardHeader>
        <CardContent>
          <Button
            variant="outline"
            onClick={handlePullCheckins}
            disabled={syncing}
          >
            <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} />
            {syncing ? 'Pobieram...' : 'Pobierz check-iny'}
          </Button>
          <p className="text-xs text-apex-muted mt-2">
            Pobiera najnowsze check-iny z Supabase do lokalnej bazy danych.
          </p>
        </CardContent>
      </Card>
    </div>
  )
}

function RfidSettings({ event, hasFreeRelay, onSave, saving }) {
  // Saved values from the server are the dirty-tracking baseline. After a successful
  // save the event query refetches, this recomputes to match `form`, and the Save
  // button auto-disables again — the visual "changes applied" signal.
  const baseline = {
    rfidMode: event.rfidMode || 'single',
    goneWindowSeconds: event.goneWindowSeconds ?? 3,
    gunBackfillSeconds: event.gunBackfillSeconds ?? 60,
    gunBackfillEnabled: event.gunBackfillEnabled ?? true,
    rssiThreshold: event.rssiThreshold ?? -9000,
    // '' represents NULL (bar disabled). Kept as a string so the empty input
    // round-trips cleanly instead of becoming NaN.
    confirmRssiCdbm: event.confirmRssiCdbm ?? '',
    minFinishSeconds: event.minFinishSeconds ?? 300,
    lapArrivalSilenceSeconds: event.lapArrivalSilenceSeconds ?? 15,
    // '' represents NULL (threshold off), like confirmRssiCdbm.
    lapRssiCdbm: event.lapRssiCdbm ?? '',
  }
  const [form, setForm] = useState(baseline)
  const isDirty = JSON.stringify(form) !== JSON.stringify(baseline)
  // A cleared number input is NaN, sent as null, which these NOT NULL columns refuse.
  const hasEmpty = ['minFinishSeconds', 'goneWindowSeconds', 'gunBackfillSeconds', 'rssiThreshold', 'lapArrivalSilenceSeconds', 'lapRssiCdbm']
    .some(k => Number.isNaN(form[k]))

  const { data: readerConfig } = useQuery({ queryKey: ['reader-config'], queryFn: () => api.reader.getConfig() })
  const { data: mainStatus, error: mainError } = useQuery({
    queryKey: ['reader-status', 'main'],
    queryFn: () => api.reader.status('main'),
    retry: false,
    refetchInterval: 10000,
    enabled: !!readerConfig?.mainIp,
  })
  const isConfigured = !!readerConfig?.mainIp
  const readerOnline = !isConfigured || (!mainError && !!mainStatus)

  const set = (key, val) => setForm(f => ({ ...f, [key]: val }))

  return (
    <Card>
      <CardHeader><CardTitle>Ustawienia RFID</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div>
            <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-2 block">Konfiguracja czytnika</span>
            <div className="space-y-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" name="rfidMode" value="single" checked={form.rfidMode === 'single'} onChange={() => set('rfidMode', 'single')} className="accent-terrain-green" />
                <span className="text-sm">Jeden czytnik — start i meta na tej samej bramce (domyślne, 95% wyścigów)</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" name="rfidMode" value="separate" checked={form.rfidMode === 'separate'} onChange={() => set('rfidMode', 'separate')} className="accent-terrain-green" />
                <span className="text-sm">Oddzielne czytniki dla startu i mety</span>
              </label>
            </div>
            {form.rfidMode === 'separate' && (
              <p className="text-xs text-apex-muted mt-2">Tematy MQTT pobierane automatycznie z konfiguracji czytnika.</p>
            )}
          </div>

          <div className="pt-2 border-t border-stone-100 space-y-4">
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Ignorowanie mety po starcie (sekundy)</span>
              <Input type="number" step="1" min="0" max="600" value={form.minFinishSeconds} onChange={e => set('minFinishSeconds', parseInt(e.target.value))} className="max-w-32" />
              <p className="text-xs text-apex-muted mt-1">
                Domyślnie: 300. Przez tyle sekund od strzału odczyty nie liczą się jako meta, bo zawodnik oddalający się od bramki startowej jest jeszcze słyszalny. Ustaw poniżej najszybszego możliwego czasu na trasie; przy krótkich testach obniż (np. 10 s). W sztafecie w dowolnej kolejności to także najkrótszy odstęp między dwoma okrążeniami jednej drużyny: ustaw poniżej najszybszego okrążenia. W sztafecie ze stałą kolejnością liczy się od przekazania zmiany.
              </p>
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Okno przejścia (sekundy)</span>
              <Input type="number" step="1" min="1" max="10" value={form.goneWindowSeconds} onChange={e => set('goneWindowSeconds', parseInt(e.target.value))} className="max-w-32" />
              <p className="text-xs text-apex-muted mt-1">
                Domyślnie: 3. Tylko start: przejście zapisuje się po tylu sekundach ciszy, z czasem najmocniejszego odczytu, bo zawodnicy stoją w strefie startu. Meta zamyka się sama 2 s po najmocniejszym odczycie, najpóźniej 6 s od pierwszego.
              </p>
            </label>
            <div className="block">
              <label className="flex items-center gap-2 cursor-pointer mb-2">
                <input type="checkbox" checked={form.gunBackfillEnabled} onChange={e => set('gunBackfillEnabled', e.target.checked)} className="accent-terrain-green" />
                <span className="text-xs font-bold uppercase tracking-widest text-apex-muted">Auto-uzupełnienie startu</span>
              </label>
              <Input type="number" step="1" min="10" max="300" value={form.gunBackfillSeconds} onChange={e => set('gunBackfillSeconds', parseInt(e.target.value))} disabled={!form.gunBackfillEnabled} className={`max-w-32 ${!form.gunBackfillEnabled ? 'opacity-40 pointer-events-none' : ''}`} />
              <p className="text-xs text-apex-muted mt-1">
                {form.gunBackfillEnabled
                  ? 'Domyślnie: 60 — po tylu sekundach od startu, uczestnicy bez odczytu chipa na starcie automatycznie dostają czas strzałki startowej. Dzięki temu ich następne przejście przez bramkę zostanie zapisane jako meta, a nie start.'
                  : 'Wyłączone — uczestnicy bez odczytu chipa na starcie NIE dostaną automatycznie czasu strzałki startowej. Uzupełnisz ich ręcznie przyciskiem „Nadaj czas strzałki” w kontroli wyścigu.'}
              </p>
            </div>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Próg sygnału (cdBm)</span>
              <Input type="number" step="50" min="-9000" max="-3000" value={form.rssiThreshold} onChange={e => set('rssiThreshold', parseInt(e.target.value))} className="max-w-32" />
              <p className="text-xs text-apex-muted mt-1">
                Domyślnie: -9000, czyli brak progu. Odczyty słabsze od tej wartości są pomijane. Start i meta biorą najmocniejszy odczyt z przejścia, więc słaby odczyt z daleka nie ustala czasu.
              </p>
            </label>
            <label className="block">
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Próg potwierdzenia przejścia (cdBm)</span>
              <Input
                type="number" step="50" min="-9000" max="-3000"
                value={form.confirmRssiCdbm}
                placeholder="wyłączony"
                onChange={e => set('confirmRssiCdbm', e.target.value === '' ? '' : parseInt(e.target.value))}
                className="max-w-32"
              />
              <p className="text-xs text-apex-muted mt-1">
                Domyślnie: wyłączony. Gdy ustawiony, przejście liczy się tylko wtedy, gdy jego najmocniejszy odczyt jest co najmniej taki. Odrzuca chip usłyszany z daleka, np. z trasy biegnącej obok bramki. Zawodnik 5 m przed antenami ma -7000…-7700, więc ustawiaj go dopiero po pomiarze na bramce.
              </p>
            </label>
          </div>

          <div className="pt-2 border-t border-stone-100 space-y-4">
            <div>
              <span className="text-xs font-bold uppercase tracking-widest text-apex-text-bright block">Sztafeta w dowolnej kolejności</span>
              {!hasFreeRelay && <p className="text-xs text-apex-muted mt-1">Brak kategorii ze sztafetą w dowolnej kolejności.</p>}
            </div>
            <label className={`block ${!hasFreeRelay ? 'opacity-60' : ''}`}>
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Cisza przed okrążeniem (sekundy)</span>
              <Input type="number" step="1" min="1" max="600" value={form.lapArrivalSilenceSeconds} onChange={e => set('lapArrivalSilenceSeconds', parseInt(e.target.value))} disabled={!hasFreeRelay} className={`max-w-32 ${!hasFreeRelay ? 'opacity-40 pointer-events-none' : ''}`} />
              <p className="text-xs text-apex-muted mt-1">
                Domyślnie: 15. Przejście pałki zamyka okrążenie drużyny tylko wtedy, gdy pałka nie była słyszana przez tyle sekund, czyli wróciła z trasy. Okrążenie dostaje zawodnik, który wrócił z trasy razem z pałką; zmiennik czekający przy bramce był słyszany wcześniej, więc go nie dostanie. Ustaw poniżej czasu, przez który pałka jest poza zasięgiem anten na jednym okrążeniu (pętla 400 m: do około 30 s).
              </p>
            </label>
            <label className={`block ${!hasFreeRelay ? 'opacity-60' : ''}`}>
              <span className="text-xs font-bold uppercase tracking-widest text-apex-muted mb-1 block">Próg okrążenia (cdBm)</span>
              <Input
                type="number" step="50" min="-9000" max="-3000"
                value={form.lapRssiCdbm}
                placeholder="wyłączony"
                onChange={e => set('lapRssiCdbm', e.target.value === '' ? '' : parseInt(e.target.value))}
                disabled={!hasFreeRelay}
                className={`max-w-32 ${!hasFreeRelay ? 'opacity-40 pointer-events-none' : ''}`}
              />
              <p className="text-xs text-apex-muted mt-1">
                Domyślnie: wyłączony. Odczyty słabsze od tej wartości są zapisywane, ale nie liczą się przy okrążeniach: nie przerywają ciszy pałki i nie robią z nikogo zawodnika, który wrócił z trasy. Zawodnik odbiegający z pałką jest słyszany jeszcze kilka metrów, około -7500…-8100; na teście 2026-11-27 te odczyty zgubiły 7 z 37 okrążeń, a -7200 policzyło wszystkie.
              </p>
            </label>
          </div>

          {readerOnline ? (
            <Button onClick={() => onSave({ ...form, confirmRssiCdbm: form.confirmRssiCdbm === '' ? null : form.confirmRssiCdbm, lapRssiCdbm: form.lapRssiCdbm === '' ? null : form.lapRssiCdbm })} disabled={saving || !isDirty || hasEmpty}>
              {saving ? 'Zapisywanie...' : hasEmpty ? 'Uzupełnij puste pola' : isDirty ? 'Zapisz ustawienia RFID' : 'Zapisano'}
            </Button>
          ) : (
            <p className="text-xs text-apex-red">Czytnik niedostępny — zapis wyłączony.</p>
          )}
        </CardContent>
    </Card>
  )
}
