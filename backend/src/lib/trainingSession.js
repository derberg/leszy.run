// A training session, a workshop, a course or a class: a sign-up that is not a
// race. Registration platforms sell these beside their races. zapisyonline
// listed AKTYWNA WARSZAWA's weekly free "Poniedziałek biegowy w Ośrodku Rozbrat
// (trening funkcjonalny)" (its regulamin: "Regulamin cyklu treningowego") as a
// race every week, with a "1 m" placeholder distance (2026-12-15).
//
// Measured on 2026-12-15 over every scraper_* table (8109 rows): every name
// with one of these stems was a non-race — the Rozbrat sessions, Warsztaty
// Mikołajkowe, Strażackie Targi i Warsztaty Ratownicze, KONFERENCJA
// SZKOLENIOWA ORGANIZATORÓW IMPREZ BIEGOWYCH, Ninja AMS KARTUZY - zajęcia
// terenowe, Zajecia brydz. No race name carried one ("Bieg treningowy" is a
// training run too, and none was listed).
//
// The stem must start a word (JS \b treats Polish letters as non-word
// characters, hence the lookbehind): "Pretreningowy" stays. szkolenie only as
// the adjective ("konferencja szkoleniowa") or the name's first word
// ("Szkolenie sędziów"): a police or border-guard training centre ("Centrum
// Szkolenia Policji") hosts real races and lends them its name (reviewer,
// 2026-12-15).
const START = '(?<![a-ząćęłńóśźż0-9])'
const TRAINING = new RegExp(START + '(?:trening|warsztat|szkoleniow|zaj[eę]ci[ae])|^\\s*szkoleni', 'i')

export function looksTrainingOrClass(name) {
  return TRAINING.test(name || '')
}
