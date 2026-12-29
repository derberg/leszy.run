import { Tag, Users, UsersRound, Flag, Settings, Camera, FileText, Handshake } from 'lucide-react'

// The sections of an event page: the tab row on the desktop, the bottom menu below 1024 px.
// `ownTitle`: the section starts with its own heading, so the phone layout adds none.
export const EVENT_TABS = [
  { value: 'categories', label: 'Kategorie', Icon: Tag },
  { value: 'participants', label: 'Uczestnicy', Icon: Users },
  { value: 'teams', label: 'Zespoły', Icon: UsersRound },
  { value: 'checkpoints', label: 'Punkty kontrolne', Icon: Flag, ownTitle: true },
  { value: 'rfid', label: 'Ustawienia RFID', Icon: Settings, ownTitle: true },
  { value: 'camera', label: 'Audyt kamery', Icon: Camera },
  { value: 'documents', label: 'Dokumenty', Icon: FileText, ownTitle: true },
  { value: 'partners', label: 'Partnerzy', Icon: Handshake, ownTitle: true },
  { value: 'settings', label: 'Ustawienia', Icon: Settings },
]

/** The section an address opens; an unknown or missing `tab` is the first one. */
export function eventTabOf(searchParams) {
  const tab = searchParams.get('tab')
  return EVENT_TABS.some(t => t.value === tab) ? tab : EVENT_TABS[0].value
}
