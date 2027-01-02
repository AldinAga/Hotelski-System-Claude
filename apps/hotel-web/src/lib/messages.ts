import { ApiError } from './api';
import { formatDate, formatRsd } from './format';
import {
  INVALID_LICENCE_GENERIC,
  INVALID_LICENCE_REASONS,
  LICENSING_NOT_CONFIGURED,
  REVOKED_HARD_LOCK_TEXT,
  SUSPENDED_HARD_LOCK_TEXT,
} from './licence-texts';

export { INVALID_LICENCE_REASONS };

/**
 * What the person at the desk reads for every error code the screens can
 * receive from hotel-api. {name} is filled from the error's details; a day is
 * shown as D.M.YYYY. A code missing here falls back to the API's own message.
 */
export const MESSAGES: Record<string, string> = {
  // connection
  network_error: 'Server nije dostupan. Proverite vezu i pokušajte ponovo.',
  unknown: 'Došlo je do greške. Pokušajte ponovo.',

  // first-run setup and activation
  setup_done: 'Prvo podešavanje je već završeno.',
  setup_token_invalid: 'Kod za prvo podešavanje nije ispravan. Prepišite ga iz loga servera (hotel-api).',
  not_activated: 'Instalacija još nije aktivirana. Prvo unesite aktivacioni kod iz Centralnog admina.',
  already_activated: 'Instalacija je već aktivirana.',
  owner_missing: 'Prvo unesite podatke vlasnika.',
  totp_invalid: 'Kod iz aplikacije za autentifikaciju nije ispravan. Unesite trenutni šestocifreni kod.',
  activation_refused: 'Centralni admin je odbio aktivacioni kod ({parentCode}). Proverite kod ili se obratite podršci.',
  activation_rejected: 'Licenca dobijena pri aktivaciji nije prošla proveru, pa instalacija nije aktivirana. Obratite se podršci.',
  licensing_not_configured: LICENSING_NOT_CONFIGURED,
  central_admin_unavailable: 'Centralni admin trenutno nije dostupan. Aktivacioni kod je verovatno još važeći; pokušajte ponovo.',
  property_missing: 'Objekat još nije podešen. Završite prvo podešavanje.',

  // sign-in and roles
  invalid_credentials: 'Neispravna e-adresa ili lozinka.',
  totp_required: 'Unesite šestocifreni kod iz aplikacije za autentifikaciju.',
  totp_not_enrolled: 'Aplikacija za autentifikaciju još nije potvrđena za ovaj nalog. Obratite se vlasniku.',
  too_many_attempts: 'Previše neuspešnih pokušaja prijave. Pokušajte ponovo za 15 minuta.',
  session_required: 'Prijavite se da biste nastavili.',
  forbidden_role: 'Vaša uloga nema pravo na ovu radnju.',
  origin_refused: 'Zahtev je poslat sa druge adrese i odbijen je. Otvorite recepciju direktno i pokušajte ponovo.',
  unsupported_media_type: 'Zahtev mora biti poslat kao JSON.',
  // Cloudflare Turnstile on sign-in (the last two are the page's own, not the API's)
  captcha_failed: 'Provera da niste robot nije prošla. Pokušajte ponovo.',
  captcha_unavailable: 'Provera da niste robot trenutno nije dostupna. Pokušajte ponovo za minut.',
  captcha_pending: 'Sačekajte da se završi provera da niste robot, pa pokušajte ponovo.',
  captcha_load_failed: 'Provera da niste robot nije mogla da se učita. Proverite vezu i osvežite stranicu.',
  captcha_reload: 'Prijava traži proveru da niste robot, a ona se nije učitala. Osvežite stranicu.',
  actor_changed: 'Vaš nalog je u međuvremenu izmenjen. Prijavite se ponovo.',
  password_too_short: 'Lozinka mora imati najmanje {min} znakova.',
  password_too_long: 'Lozinka može imati najviše {max} znakova.',

  // licence
  safe_mode_blocked:
    'Licenca je istekla. U sigurnom režimu ova radnja nije dozvoljena; pregled, odjava gostiju, naplata, računi i zatvaranje dana i dalje rade.',
  expired_hard_lock: 'Licenca je istekla i sistem je zaključan. Obratite se podršci.',
  licence_suspended: 'Pretplata je suspendovana ili otkazana. Obratite se podršci.',
  licence_revoked: 'Instalacija je opozvana. Obratite se podršci.',
  invalid_license: INVALID_LICENCE_GENERIC,
  module_not_licensed: 'Ovaj modul nije uključen u licencu.',
  route_not_classified: 'Ova radnja nije razvrstana za licencu. Obratite se podršci.',
  limit_exceeded: 'Licenca dozvoljava najviše {limit} (traženo {wanted}). Za više se obratite podršci.',

  // input
  validation_failed: 'Proverite polje „{field}“.',

  // unit types and units
  unit_type_not_found: 'Tip jedinice ne postoji. Osvežite stranicu.',
  unit_type_code_taken: 'Tip jedinice sa ovom oznakom već postoji.',
  unit_type_in_use: 'Tip ima aktivne jedinice. Prvo ih premestite na drugi tip ili isključite.',
  unit_type_inactive: 'Tip jedinice je isključen. Izaberite aktivan tip.',
  unit_not_found: 'Jedinica ne postoji. Osvežite stranicu.',
  unit_name_taken: 'Jedinica sa ovim nazivom već postoji.',
  unit_inactive: 'Jedinica je isključena.',
  unit_has_blocks: 'Jedinica ima blokadu koja još traje. Prvo uklonite blokadu, pa ponovo pokušajte.',
  unit_has_stays:
    'Jedinici je dodeljen boravak koji još traje. Boravak rezervisan po tipu premestite na drugu jedinicu na stranici rezervacije; boravak na jedinici bez tipa ne može da se premesti, pa ga otkažite ili sačekajte da se završi.',
  inventory_conflict: 'Za {day} je već prodato ili blokirano više jedinica nego što bi ostalo posle ove izmene.',
  scope_not_found: 'Tip ili jedinica ne postoji. Osvežite stranicu.',

  // blocks
  unit_occupied: 'Jedinica je u tom periodu zauzeta boravkom.',
  block_overlap: 'Jedinica je u tom periodu već blokirana.',
  block_ended: 'Blokada je završena i ne može se ukloniti.',
  block_not_found: 'Blokada ne postoji. Osvežite stranicu.',
  block_managed_by_ical: 'Ovu blokadu vodi iCal kalendar kanala i ne može se ukloniti ručno. Uklonite ili isključite feed u podešavanjima iCal kalendara.',

  // iCal in the calendar: converting a channel block, the conflict list (phase 4i)
  ical_event_not_found: 'Rezervacija sa kanala više ne postoji u kalendaru. Osvežite kalendar.',
  ical_event_ended: 'Rezervacija sa kanala je završena i ne može se pretvoriti u našu rezervaciju.',
  ical_reservation_cancelled: 'Ova rezervacija sa kanala je već pretvorena u našu rezervaciju koja je otkazana. Napravite novu rezervaciju ručno.',
  licence_expired_refresh: 'Licenca je istekla ili iCal modul nije u licenci, pa osvežavanje kalendara kanala nije moguće. Postojeće blokade ostaju.',
  ical_conflict_not_found: 'Stavka ne postoji. Osvežite stranicu.',
  ical_conflict_automatic: 'Ovu stavku zatvara sinhronizacija sama kad se uzrok ukloni.',

  // rates
  rate_plan_not_found: 'Cenovnik ne postoji. Osvežite stranicu.',
  rate_plan_code_taken: 'Cenovnik sa ovom oznakom već postoji.',
  rate_plan_inactive: 'Cenovnik nije aktivan.',
  range_too_long: 'Opseg može imati najviše {max} dana.',
  scope_not_priced: 'Jedinica ima tip; cene se unose za tip jedinice.',

  // reservations (front desk: calendar, new reservation, reservation page)
  no_availability: 'Nema slobodnih jedinica za {day}.',
  price_missing: 'Za {day} nije uneta cena.',
  closed: 'Dan {day} je zatvoren za prodaju.',
  bad_date: 'Neispravan datum.',
  departure_not_after_arrival: 'Datum odlaska mora biti posle datuma dolaska.',
  arrival_in_past: 'Datum dolaska ne može biti u prošlosti.',
  arrival_before_business_date: 'Datum dolaska je pre otvorenog poslovnog dana. Izaberite dolazak od poslovnog dana nadalje.',
  too_long: 'Boravak može trajati najviše 365 noći.',
  unit_taken: 'Jedinica je već zauzeta u tom periodu.',
  unit_blocked: 'Jedinica je blokirana u tom periodu.',
  unit_type_mismatch: 'Jedinica nije rezervisanog tipa.',
  unit_unchanged: 'Gost je već u toj jedinici.',
  stay_in_house_use_move: 'Gost je u kući; premestite ga radnjom „Premesti”.',
  reservation_not_found: 'Rezervacija ne postoji. Osvežite stranicu.',
  reservation_not_cancellable: 'Rezervacija se ne može otkazati u ovom stanju.',
  stay_not_found: 'Boravak ne postoji. Osvežite stranicu.',
  stay_not_assignable: 'Boravku se ne može dodeliti jedinica u ovom stanju.',
  // changing the dates of a stay (details.nights: the nights already on the folio)
  nights_already_posted: 'Smeštaj za noći {nights} je već knjižen na folio, pa se one ne mogu ukloniti.',
  arrival_change_in_house: 'Dolazak prijavljenog gosta se ne menja.',
  departure_before_business_date: 'Odlazak ne može biti pre otvorenog poslovnog dana ({businessDate}).',
  dates_unchanged: 'Datumi su isti kao pre.',
  version_conflict: 'Rezervaciju je u međuvremenu neko izmenio. Osvežite prikaz i pokušajte ponovo.',

  // business day and night audit
  business_day_mismatch: 'Otvoren je drugi poslovni dan ({open}). Osvežite prikaz.',
  business_day_in_future: 'Poslovni dan {day} još nije počeo (danas je {today}) i ne može da se zatvori.',
  close_blocked: 'Gosti koji odlaze još nisu odjavljeni. Odjavite ih, pa zatvorite dan.',
  close_failed: 'Noćenje nije moglo da se proknjiži, pa je dan ostao otvoren. Obratite se podršci.',
  business_day_not_found: 'Poslovni dan nije zatvoren ili ne postoji.',

  // folio documents (non-fiscal receipt, pro forma)
  document_empty: 'Folio nema nijednu stavku ni plaćanje, pa dokument ne može da se izda.',
  document_not_found: 'Dokument ne postoji. Osvežite stranicu.',

  // folio: charges, payments, refunds, corrections
  line_not_found: 'Stavka folija ne postoji. Osvežite stranicu.',
  payment_not_found: 'Plaćanje ne postoji. Osvežite stranicu.',
  folio_closed: 'Folio je zatvoren i ne prima nove stavke ni plaćanja.',
  // training mode (proforma-and-test-mode.md)
  training_closed: 'Objekat već ima pravu uplatu, pa se test režim više ne može uključiti.',
  non_fiscal_not_allowed: 'Nefiskalni račun pri naplati je dozvoljen objektu kome je fiskalni račun po izboru, a ostalima samo u test režimu.',
  card_link_in_training: 'Link za plaćanje karticom je pravi novac i ne ide uz test režim (obuka): dok je test režim uključen link se ne šalje, a dok postoji otvoren link test režim se ne uključuje.',
  fiscal_device_missing: 'Fiskalni uređaj nije povezan, pa fiskalni račun ne može da se izda.',
  sef_training_document: 'Faktura izdata u test režimu (obuka) se ne šalje na SEF.',
  proforma_folio_closed: 'Folio je zatvoren: predračun se izdaje samo za otvoren folio.',
  training_charges_open:
    'Folio ima probna zaduženja (obuka) koja nisu stornirana, pa prava naplata, odjava i pravi dokument čekaju. Stornirajte ih i, ako treba, zadužite pravi iznos, pa pokušajte ponovo.',
  idempotency_key_reused:
    'Ovaj zahtev je već zabeležen, ali sa drugačijim podacima. Zatvorite prozor i proverite folio pre nego što pokušate ponovo.',
  stay_not_chargeable: 'Na boravak u ovom stanju ne mogu se dodavati zaduženja.',
  cannot_reverse_correction: 'Storno stavka se ne može stornirati.',
  line_already_reversed: 'Stavka je već stornirana.',
  refund_exceeds_credit: 'Povraćaj ne može biti veći od preplate na foliju ({creditMinor}).',
  refund_exceeds_real_credit:
    'Prava preplata je manja ({creditMinor}). Vratite najviše toliko: probni deo preplate (obuka) se ne isplaćuje kao pravi novac.',
  cannot_void_reversal: 'Storno plaćanja se ne može stornirati.',
  payment_already_voided: 'Plaćanje je već stornirano.',

  // check-in and check-out
  check_in_wrong_day: 'Dolazak je {arrival}, a poslovni dan je {businessDate}. Zatvorite poslovni dan pre prijave gosta.',
  // The same code when the arrival is already behind the business day (see messageFor).
  check_in_wrong_day_past: 'Dolazak je bio {arrival}, a poslovni dan je {businessDate}. Prijava na dan dolaska više nije moguća.',
  unit_required: 'Prvo dodelite jedinicu boravku.',
  reservation_not_confirmed: 'Rezervacija nije potvrđena, pa se gost ne može prijaviti.',
  stay_not_expected: 'Prijaviti se može samo gost čiji se dolazak očekuje. Osvežite prikaz.',
  stay_not_in_house: 'Odjaviti se može samo gost koji je prijavljen. Osvežite prikaz.',
  folio_balance_open: 'Saldo folija nije nula ({balanceMinor}). Naplatite ili vratite razliku pre odjave.',
  // Real and training money are settled apart (proforma-and-test-mode.md, "Saldo"): the total may be 0 and still refused.
  training_balance_open:
    'Probne uplate (obuka) ne pokrivaju prava zaduženja, niti prave uplate probna. Probni deo folija mora biti izmiren pre odjave: stornirajte probnu uplatu ili probnu stavku.',

  // guests of a stay
  guest_not_found: 'Gost ne postoji. Osvežite stranicu.',
  guest_not_on_stay: 'Gost nije na ovom boravku. Osvežite stranicu.',
  guest_already_on_stay: 'Gost je već na ovom boravku.',
  too_many_guests: 'Na boravku može biti najviše {limit} gostiju (odrasli i deca zajedno).',
  primary_guest_required: 'Nosilac boravka se ne može ukloniti. Prvo postavite drugog nosioca.',
  stay_not_editable: 'Gosti se ne mogu menjati na boravku u ovom stanju.',

  // e-Turista
  guest_reported_eturista: 'Gost je već prijavljen na e-Turistu, pa se ne može ukloniti sa boravka.',
  eturista_guest_in_house: 'Gost još nije odjavljen. Odjavu na e-Turisti unesite posle odjave gosta.',
  stay_guest_not_found: 'Gost nije na tom boravku. Osvežite listu.',
  eturista_status_final: 'Ova prijava je već uneta na e-Turistu i više se ne menja.',
  eturista_not_reported: 'Odjava se beleži tek kad je prijava gosta uneta na e-Turistu (ili nije obavezna).',

  // reservation e-mails
  message_not_found: 'Poruka ne postoji. Osvežite stranicu.',
  message_already_sent: 'Poruka je već poslata.',
  message_has_no_recipient: 'Gost nema e-adresu, pa poruka ne može da se pošalje.',
  message_reservation_cancelled: 'Rezervacija je otkazana, pa potvrda ne može da se pošalje.',

  // companies (hotel.b2b)
  company_not_found: 'Firma ne postoji. Osvežite stranicu.',
  company_inactive: 'Firma je deaktivirana i ne može se dodeliti rezervaciji.',
  company_duplicate: 'Firma sa ovim PIB-om već postoji.',
  company_account_in_use: 'Firma se ne može menjati dok na rezervaciji postoji plaćanje na račun firme.',
  api_key_reservation_has_payment: 'Rezervaciju sa uplatom ne može da otkaže MCP ključ. Otkažite je u recepciji.',
  no_company: 'Rezervacija nema firmu, pa se plaćanje na račun firme i faktura firmi ne mogu evidentirati. Prvo dodelite firmu rezervaciji.',
  reservation_not_editable: 'Rezervacija se ne može menjati u ovom stanju.',
  // company invoice and SEF
  not_company_invoice: 'Samo faktura firmi može da se pošalje na SEF.',
  sef_not_enabled: 'Slanje na SEF nije uključeno za ovu firmu.',
  sef_not_submitted: 'Dokument još nije poslat na SEF.',

  // housekeeping and cleaner links
  task_not_found: 'Zadatak ne postoji. Osvežite stranicu.',
  task_not_open: 'Zadatak više nije otvoren. Osvežite stranicu.',
  cleaner_not_found: 'Čistač ne postoji. Osvežite stranicu.',
  cleaner_inactive: 'Čistač je deaktiviran.',
  // maintenance
  issue_not_found: 'Kvar ne postoji. Osvežite stranicu.',
  issue_resolved: 'Kvar je već rešen i ne može da se menja.',
  // The cleaner's public page: one answer for every failure.
  not_found: 'Ovaj link više ne važi.',

  // POS link
  device_not_found: 'POS uređaj ne postoji. Osvežite stranicu.',
  device_unauthorized: 'POS uređaj nije prepoznat ili je opozvan.',
  charge_not_found: 'Račun sa POS-a nije poslat na foliju.',

  // automation keys (MCP)
  mcp_key_not_found: 'MCP ključ ne postoji. Osvežite stranicu.',

  // users (auth/users.service.ts)
  role_not_allowed: 'Samo vlasnik može da postavi vlasnika ili da menja nalog vlasnika.',
  user_not_found: 'Korisnik ne postoji. Osvežite stranicu.',
  cannot_modify_self: 'Svoj nalog ne možete menjati na ovom ekranu.',
  email_taken: 'Korisnik sa ovom e-adresom već postoji.',
  totp_not_applicable: 'Ova uloga se prijavljuje bez koda iz aplikacije za autentifikaciju.',
};

/** Field names in validation_failed details, as the forms label them. */
export const FIELD_LABELS: Record<string, string> = {
  code: 'Oznaka',
  name: 'Naziv',
  capacity: 'Kapacitet',
  beds: 'Ležajevi',
  unitTypeId: 'Tip',
  from: 'Od',
  to: 'Do',
  reason: 'Razlog',
  note: 'Napomena',
  priceMinor: 'Cena po noći',
  closed: 'Zatvoreno',
  scope: 'Za koga važi cena',
  board: 'Usluga',
  discount7Pct: 'Popust 7+ noći',
  discount30Pct: 'Popust 30+ noći',
  email: 'E-adresa',
  password: 'Lozinka',
  propertyName: 'Naziv objekta',
  legalKind: 'Pravni oblik',
  setupToken: 'Kod za prvo podešavanje',
  legalName: 'Pun naziv',
  taxId: 'PIB',
  registryId: 'Matični broj / JMBG',
  vatPayer: 'Obveznik PDV-a',
  address: 'Adresa',
  postalCode: 'Poštanski broj',
  city: 'Mesto',
  activityCode: 'Šifra delatnosti',
  bankAccount: 'Broj računa',
  phone: 'Telefon',
  accommodationCategory: 'Kategorija smeštaja',
  categorizationNumber: 'Broj rešenja o kategorizaciji',
  kind: 'Vrsta lica',
  fiscalComplianceMode: 'Način fiskalizacije',
  source: 'Izvor',
  channel: 'Kanal',
  'holder.firstName': 'Ime',
  'holder.lastName': 'Prezime',
  'holder.email': 'E-adresa',
  'holder.phone': 'Telefon',
  'holder.language': 'Jezik',
  stays: 'Boravci',
  arrival: 'Dolazak',
  departure: 'Odlazak',
  adults: 'Odrasli',
  children: 'Deca',
  ratePlanId: 'Cenovnik',
  unitId: 'Jedinica',
  version: 'Verzija',
  q: 'Pretraga gostiju',
  guestId: 'Gost',
  firstName: 'Ime',
  lastName: 'Prezime',
  // folio: charges, payments, refunds and corrections
  description: 'Opis',
  amountMinor: 'Iznos',
  vatRateBp: 'PDV stopa',
  method: 'Način plaćanja',
  reference: 'Referenca',
  key: 'Ključ zahteva',
  'guest.firstName': 'Ime',
  'guest.lastName': 'Prezime',
  'guest.email': 'E-adresa',
  'guest.phone': 'Telefon',
  // companies (hotel.b2b)
  pib: 'PIB',
  registryNo: 'Matični broj',
  country: 'Država',
  paymentTermsDays: 'Rok plaćanja',
  sefEnabled: 'Slanje na SEF',
  companyId: 'Firma',
  // business settings and the day close (Task 12)
  autoCloseTime: 'Vreme automatskog zatvaranja',
  noShowCharge: 'Kad gost ne dođe',
  accommodationVatBp: 'PDV stopa smeštaja',
  vatRatesBp: 'Dozvoljene stope za zaduženja',
  // The labels of the "Boravišna taksa" fieldset on Poslovanje, as the form shows them.
  touristTaxMode: 'Način obračuna',
  touristTaxAmountMinor: 'Iznos',
  touristTaxOnReceipt: 'Prikaz na računu',
  day: 'Poslovni dan',
  // maintenance
  title: 'Naslov',
  severity: 'Ozbiljnost',
  outOfOrderUntil: 'Van funkcije do',
  // automation keys (MCP); their "name" is "Naziv" above
  expiresInDays: 'Rok važenja',
  // users ("active" has no label: the screen sends it from its buttons, always a boolean, never typed)
  role: 'Uloga',
  // e-Turista: the guest's identity fields (PATCH /guests/:id), also the names of missingFields on the list.
  // No "status": the list's buttons send it, never typed.
  sex: 'Pol',
  birthDate: 'Datum rođenja',
  citizenship: 'Državljanstvo',
  documentType: 'Vrsta dokumenta',
  documentNumber: 'Broj dokumenta',
};

/** "stays[0].adults" → "adults": the forms show one stay at a time. */
function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? FIELD_LABELS[field.replace(/^stays\[\d+\]\./, '')] ?? field;
}

function fill(template: string, details: Record<string, unknown> | null): string | null {
  let missing = false;
  const out = template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const v = details?.[key];
    if (v === undefined || v === null) {
      missing = true;
      return '';
    }
    if (key === 'field') return fieldLabel(String(v));
    if (key === 'nights' && Array.isArray(v)) return v.map((n) => formatDate(String(n))).join(', ');
    const isDayKey = key === 'day' || key === 'arrival' || key === 'businessDate' || key === 'today' || key === 'open';
    if (isDayKey && typeof v === 'string') return formatDate(v);
    if ((key === 'balanceMinor' || key === 'creditMinor') && typeof v === 'number') return formatRsd(v);
    return String(v);
  });
  return missing ? null : out;
}

/**
 * check_in_wrong_day means two things: the open business day is still behind
 * the arrival (close it first), or it is already past it (nothing to close).
 */
function codeFor(err: ApiError): string {
  if (err.code !== 'check_in_wrong_day') return err.code;
  const { arrival, businessDate } = err.details ?? {};
  return typeof arrival === 'string' && typeof businessDate === 'string' && arrival < businessDate
    ? 'check_in_wrong_day_past'
    : err.code;
}

/**
 * 403s of the licence guard that say more when the details are known: why the licence is invalid (details.reason),
 * which status locks an expired hard_lock licence (details.licenceStatus) and which module is missing (details.module).
 * null: the plain MESSAGES entry applies.
 */
function licenceRefusal(err: ApiError): string | null {
  const d = err.details;
  if (err.code === 'invalid_license' && typeof d?.reason === 'string') return ownEntry(INVALID_LICENCE_REASONS, d.reason) ?? null;
  if (err.code === 'expired_hard_lock') {
    if (d?.licenceStatus === 'revoked') return REVOKED_HARD_LOCK_TEXT;
    if (d?.licenceStatus === 'suspended' || d?.licenceStatus === 'cancelled') return SUSPENDED_HARD_LOCK_TEXT;
  }
  if (err.code === 'module_not_licensed' && typeof d?.module === 'string') {
    const name = ownEntry(MODULE_NAMES, d.module);
    if (name) return `Modul „${name}“ nije uključen u licencu. Za uključivanje se obratite podršci.`;
  }
  // assertLimit sends the limit key (users, rooms, ...): say which limit is full, not only its number.
  if (err.code === 'limit_exceeded' && typeof d?.key === 'string' && typeof d.limit === 'number' && typeof d.wanted === 'number') {
    const name = ownEntry(LIMIT_NAMES, d.key);
    if (name) return `Licenca dozvoljava najviše ${d.limit} (${name}), a traženo je ${d.wanted}. Za više se obratite podršci.`;
  }
  return null;
}

/** The text to show for any error a screen caught. */
export function messageFor(err: unknown): string {
  if (!(err instanceof ApiError)) return MESSAGES.unknown;
  const refusal = licenceRefusal(err);
  if (refusal) return refusal;
  const template = MESSAGES[codeFor(err)];
  if (template) {
    const text = fill(template, err.details);
    if (text !== null) return text;
  }
  return err.message || MESSAGES.unknown;
}

/** Manifest names of the hotel modules (product/manifest.json); a key not listed is shown as it is. */
export const MODULE_NAMES: Record<string, string> = {
  'hotel.core': 'Recepcija i rezervacije',
  'hotel.folio': 'Folio i plaćanja',
  'hotel.eturista': 'e-Turista',
  'hotel.fiscal_rs': 'Fiskalizacija',
  'hotel.card_payments': 'Plaćanje karticom',
  'hotel.rates_advanced': 'Napredne cene',
  'hotel.housekeeping': 'Čišćenje',
  'hotel.maintenance': 'Održavanje',
  'hotel.b2b': 'Firme i agencije',
  'hotel.booking_engine': 'Online rezervacije',
  'hotel.website': 'Sajt',
  'hotel.guest_portal': 'Portal za goste',
  'hotel.messaging': 'Poruke gostima',
  'hotel.channels': 'Channel manager',
  'hotel.pos_link': 'POS veza',
  'hotel.door_locks': 'Brave i pristup',
  'hotel.rentals': 'Stan na dan',
  'hotel.owners': 'Vlasnici jedinica',
};

/** Limit names (manifest `limit_types`), as the licence screen lists them. */
export const LIMIT_NAMES: Record<string, string> = {
  rooms: 'Jedinice (sobe ili stanovi)',
  users: 'Korisnici',
  devices: 'Uređaji',
  lock_encoders: 'Enkoderi kartica',
  website_languages: 'Jezici sajta',
  gallery_storage_gb: 'Prostor za galeriju',
  owners: 'Vlasnici jedinica',
  installations: 'Instalacije',
};

/**
 * Why the Centralni admin refuses the full heartbeat, in Serbian. Only codes its heartbeat path really sends
 * (Admin Panel origin/master f8239fd): validation_error is the default of unprocessable (common/validation.ts:5,
 * used in installation-api/heartbeat-input.ts:39, 53–59, 74–78, 97, 123), unknown_field common/validation.ts:53
 * (heartbeat-input.ts:76, 121), invalid_timestamp heartbeat-input.ts:45, seq_out_of_range
 * installation-api.service.ts:157. Any other code gets the generic sentence of telemetryRefusalText.
 */
export const TELEMETRY_REFUSALS: Record<string, string> = {
  unknown_field: 'Centralni admin je stariji i ne zna nova polja',
  validation_error: 'Centralni admin ne prihvata oblik podataka',
  invalid_timestamp: 'Centralni admin ne prihvata vreme u podacima',
  seq_out_of_range: 'redni broj izveštaja je van dozvoljenog opsega',
};

/** The refusal sentence: a confirmed code in Serbian, any other code shown only as a short safe word. */
export function telemetryRefusalText(code: string): string {
  const known = ownEntry(TELEMETRY_REFUSALS, code);
  if (known) return `Centralni admin odbija izveštaje o radu ove instalacije: ${known}.`;
  const safe = String(code).replace(/[^\w.-]/g, '?').slice(0, 40) || '?';
  return `Centralni admin je odbio telemetriju (šifra: ${safe}).`;
}

/**
 * The entry of `dict` for `key`, or undefined. Own keys only: a key from the server such as
 * "constructor" or "__proto__" must not hit Object.prototype.
 */
export function ownEntry(dict: Record<string, string>, key: string | null | undefined): string | undefined {
  return typeof key === 'string' && Object.hasOwn(dict, key) ? dict[key] : undefined;
}
