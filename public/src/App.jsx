import { lazy, Suspense, useEffect } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import CookieBanner from './components/CookieBanner.jsx'
import Footer from './components/Footer.jsx'
import RouteTracker from './components/RouteTracker.jsx'
import Landing from './pages/Landing.jsx'
import NotFound from './pages/NotFound.jsx'

// Lazy-loaded routes — heavy dependencies (Leaflet, QR libs) only load when needed
const Kalendarz = lazy(() => import('./pages/Kalendarz.jsx'))
const EventPage = lazy(() => import('./pages/EventPage.jsx'))
const DodajWydarzenie = lazy(() => import('./pages/DodajWydarzenie.jsx'))
const Home = lazy(() => import('./pages/Home.jsx'))
const EventHub = lazy(() => import('./pages/EventHub.jsx'))
const Results = lazy(() => import('./pages/Results.jsx'))
const ZapisyTrasa = lazy(() => import('./pages/zapisy/Trasa.jsx'))
const ZapisyZapis = lazy(() => import('./pages/zapisy/Zapis.jsx'))
const ZapisyZapisano = lazy(() => import('./pages/zapisy/Zapisano.jsx'))
const ZapisyVoucher = lazy(() => import('./pages/zapisy/Voucher.jsx'))
const ZapisySklep = lazy(() => import('./pages/zapisy/Sklep.jsx'))
const ZapisyDruzyna = lazy(() => import('./pages/zapisy/Druzyna.jsx'))
const ZapisyListaStartowa = lazy(() => import('./pages/zapisy/ListaStartowa.jsx'))
const ZapisyZamowienie = lazy(() => import('./pages/zapisy/Zamowienie.jsx'))
const ZapisyZgoda = lazy(() => import('./pages/zapisy/Zgoda.jsx'))
const ZapisyPrzekaz = lazy(() => import('./pages/zapisy/Przekaz.jsx'))
const ZapisyPrzekazanie = lazy(() => import('./pages/zapisy/Przekazanie.jsx'))
const ZapisyInformacja = lazy(() => import('./pages/zapisy/InformacjaODanych.jsx'))
const Volunteer = lazy(() => import('./pages/Volunteer.jsx'))
const Checkin = lazy(() => import('./pages/Checkin.jsx'))
const AdminCheckin = lazy(() => import('./pages/AdminCheckin.jsx'))
const BieguHub = lazy(() => import('./pages/BieguHub.jsx'))
const LandingPage = lazy(() => import('./pages/LandingPage.jsx'))
const Login = lazy(() => import('./pages/Login.jsx'))
const Onboarding = lazy(() => import('./pages/Onboarding.jsx'))
const Profil = lazy(() => import('./pages/Profil.jsx'))
const Zapisy = lazy(() => import('./pages/profil/Zapisy.jsx'))
const Wyniki = lazy(() => import('./pages/profil/Wyniki.jsx'))
const Obserwowane = lazy(() => import('./pages/profil/Obserwowane.jsx'))
const Zgloszenia = lazy(() => import('./pages/profil/Zgloszenia.jsx'))
const Klub = lazy(() => import('./pages/profil/Klub.jsx'))
const Ustawienia = lazy(() => import('./pages/profil/Ustawienia.jsx'))
const UserProfile = lazy(() => import('./pages/UserProfile.jsx'))
const InviteAccept = lazy(() => import('./pages/InviteAccept.jsx'))
const ClubLayout = lazy(() => import('./pages/klub/ClubLayout.jsx'))
const KlubPanel = lazy(() => import('./pages/klub/Panel.jsx'))
const KlubCzlonkowie = lazy(() => import('./pages/klub/Czlonkowie.jsx'))
const KlubZaproszenia = lazy(() => import('./pages/klub/Zaproszenia.jsx'))
const KlubUstawienia = lazy(() => import('./pages/klub/Ustawienia.jsx'))
const KlubWydarzenia = lazy(() => import('./pages/klub/Wydarzenia.jsx'))
const KlubUmowaOrganizatora = lazy(() => import('./pages/klub/UmowaOrganizatora.jsx'))
const KlubEventEditor = lazy(() => import('./pages/klub/wydarzenia/EventEditor.jsx'))
const KlubEventPodglad = lazy(() => import('./pages/klub/wydarzenia/Podglad.jsx'))
const PolitykaPrywatnosci = lazy(() => import('./pages/PolitykaPrywatnosci.jsx'))
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy.jsx'))
const Regulamin = lazy(() => import('./pages/Regulamin.jsx'))
const Reklamacje = lazy(() => import('./pages/Reklamacje.jsx'))
const PodmiotyPrzetwarzajace = lazy(() => import('./pages/PodmiotyPrzetwarzajace.jsx'))
const WypiszPodsumowanie = lazy(() => import('./pages/WypiszPodsumowanie.jsx'))
const WypiszMarketing = lazy(() => import('./pages/WypiszMarketing.jsx'))
const ZgodaMaile = lazy(() => import('./pages/ZgodaMaile.jsx'))

function ScrollToTop() {
  const { pathname } = useLocation()
  useEffect(() => { window.scrollTo(0, 0) }, [pathname])
  return null
}

function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-screen">
      <div className="font-mono text-sm text-apex-muted animate-pulse">Ładowanie...</div>
    </div>
  )
}

export default function App() {
  return (
    <>
      <ScrollToTop />
      <RouteTracker />
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/kalendarz/dodaj" element={<DodajWydarzenie />} />
          <Route path="/kalendarz/:slug" element={<EventPage />} />
          <Route path="/kalendarz/:slug/:edition" element={<EventPage />} />
          <Route path="/kalendarz" element={<Kalendarz />} />
          <Route path="/events" element={<Home />} />
          <Route path="/events/:slug" element={<EventHub />} />
          <Route path="/events/:slug/trasa" element={<ZapisyTrasa />} />
          <Route path="/events/:slug/zapis/:categoryId" element={<ZapisyZapis />} />
          <Route path="/events/:slug/zapisano" element={<ZapisyZapisano />} />
          <Route path="/events/:slug/voucher" element={<ZapisyVoucher />} />
          <Route path="/events/:slug/sklep" element={<ZapisySklep />} />
          <Route path="/events/:slug/przekaz/:registrationId" element={<ZapisyPrzekaz />} />
          <Route path="/events/:slug/druzyna/:teamId" element={<ZapisyDruzyna />} />
          <Route path="/events/:slug/lista" element={<ZapisyListaStartowa />} />
          <Route path="/events/:slug/informacja-o-danych" element={<ZapisyInformacja />} />
          <Route path="/zamowienie/:orderId" element={<ZapisyZamowienie />} />
          <Route path="/zgoda" element={<ZapisyZgoda />} />
          <Route path="/przekazanie" element={<ZapisyPrzekazanie />} />
          <Route path="/events/:slug/results" element={<Results />} />
          <Route path="/events/:slug/results/live" element={<Results />} />
          <Route path="/events/:slug/results/:categoryId" element={<Results />} />
          <Route path="/events/:slug/volunteer" element={<Volunteer />} />
          <Route path="/events/:slug/checkin" element={<Checkin />} />
          <Route path="/events/:slug/admin/checkin" element={<AdminCheckin />} />
          <Route path="/listy" element={<BieguHub />} />
          <Route path="/listy/*" element={<LandingPage />} />
          <Route path="/login" element={<Login />} />
          <Route path="/wypisz-podsumowanie" element={<WypiszPodsumowanie />} />
          <Route path="/wypisz-marketing" element={<WypiszMarketing />} />
          <Route path="/zgoda-maile" element={<ZgodaMaile />} />
          <Route path="/onboarding" element={<Onboarding />} />
          <Route path="/profil" element={<Profil />}>
            <Route index element={<Navigate to="obserwowane" replace />} />
            <Route path="zapisy" element={<Zapisy />} />
            <Route path="wyniki" element={<Wyniki />} />
            <Route path="obserwowane" element={<Obserwowane />} />
            <Route path="zgloszenia" element={<Zgloszenia />} />
            <Route path="klub" element={<Klub />} />
            <Route path="ustawienia" element={<Ustawienia />} />
          </Route>
          <Route path="/u/:username" element={<UserProfile />} />
          {/* Bare /klub/:slug is a STATIC public page (Vercel-served) — the SPA
              only owns sub-paths. The index redirect fires solely for client-side
              navigations / clubs without a static page. */}
          <Route path="/klub/:slug/dolacz" element={<InviteAccept />} />
          <Route path="/klub/:slug" element={<ClubLayout />}>
            <Route index element={<Navigate to="panel" replace />} />
            <Route path="panel" element={<KlubPanel />} />
            <Route path="czlonkowie" element={<KlubCzlonkowie />} />
            <Route path="wydarzenia" element={<KlubWydarzenia />} />
            <Route path="wydarzenia/umowa" element={<KlubUmowaOrganizatora />} />
            <Route path="wydarzenia/:eventId" element={<KlubEventEditor />} />
            <Route path="wydarzenia/:eventId/podglad" element={<KlubEventPodglad />} />
            <Route path="wydarzenia/:eventId/:step" element={<KlubEventEditor />} />
            <Route path="zaproszenia" element={<KlubZaproszenia />} />
            <Route path="ustawienia" element={<KlubUstawienia />} />
          </Route>
          <Route path="/polityka-prywatnosci" element={<PolitykaPrywatnosci />} />
          <Route path="/privacy-policy" element={<PrivacyPolicy />} />
          <Route path="/regulamin" element={<Regulamin />} />
          <Route path="/reklamacje" element={<Reklamacje />} />
          <Route path="/podmioty-przetwarzajace" element={<PodmiotyPrzetwarzajace />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      <Footer />
      <CookieBanner />
    </>
  )
}
