import { ApiError } from './api';
import { formatDateTime, formatDay } from './format';
import { showsStale, type IcalChannel, type IcalConflict, type IcalDirection, type IcalFeed, type IcalFeedStatus } from './ical-types';
import { messageFor } from './messages';

export const CHANNEL_LABELS: Record<IcalChannel, string> = {
  airbnb: 'Airbnb',
  booking: 'Booking.com',
  expedia: 'Expedia',
  vrbo: 'Vrbo',
  other: 'Drugi kanal',
};

export const DIRECTION_LABELS: Record<IcalDirection, string> = {
  import: 'Uvoz sa kanala',
  export: 'Izvoz ka kanalu',
};

export const STATUS_LABELS: Record<IcalFeedStatus, string> = {
  never: 'Još nije povučeno',
  ok: 'U redu',
  stale: 'Zastarelo',
  failing: 'Greška pri povlačenju',
  paused: 'Pauzirano',
  unit_inactive: 'Jedinica je isključena',
  hub_not_paired: 'Nije povezano sa hubom',
  export_unavailable: 'Izvoz stiže kasnije',
};

export const EXPORT_LATER = 'Izvoz stiže kasnije';
export const EXPORT_LATER_HELP =
  'Naše zauzete noći za sada ne mogu da se pošalju kanalu preko iCal-a. Uvoz sa kanala radi.';

/** Under every channel and on top of the list: the window for a double booking exists always. */
export const DELAY_NOTE =
  'iCal nije trenutan. Između rezervacije na kanalu i zatvaranja kod drugih prođe od 15 minuta do nekoliko sati; u tom prozoru je moguća dupla rezervacija.';

export const STALE_WARNING =
  'Dok je feed zastareo, rezervacije sa kanala koje nismo videli ne zatvaraju noći kod nas. Datume ne zatvaramo sami, pa proverite kanal ručno pre prodaje.';

/** Shown in the new-feed form when the unit's type has more than one active unit. */
export const SHARED_TYPE_NOTE =
  'Ovaj tip ima više jedinica. Svaka jedinica je poseban oglas na kanalu i dobija svoj feed; blokada jedne jedinice ne zatvara ostale.';

export const NO_ICAL_AT_CHANNEL =
  'Ako vaš nalog na kanalu nema opciju za uvoz i izvoz kalendara, iCal veza za taj kanal se ne uključuje. Ručni unos .ics fajla ne postoji; za takav kanal potreban je channel manager.';

export const EXPORT_LINK_WARNING =
  'Sačuvajte link sada; posle zatvaranja ga ne možemo ponovo prikazati. Posle rotacije stari link prestaje da radi čim hub primi promenu (odmah dok je instalacija povezana sa hubom).';

export const DELETE_WARNING = 'Blokade sa ovog feed-a se odmah uklanjaju.';

/** The description of a channel block in the calendar (shown also without the licence: the blocks stay). */
export const CHANNEL_BLOCK_LABEL = 'Zauzeto na kanalu (iCal)';
/** The mark on a stay bar with an open iCal conflict. */
export const CONFLICT_MARK = 'Moguća dupla rezervacija (iCal)';
export const CONVERT = 'Pretvori u rezervaciju';
export const CONVERT_HELP =
  'iCal ne šalje ime gosta ni broj osoba: unesite ih sa kanala. Datumi i jedinica dolaze sa kanala i ovde se ne menjaju; boravak koji je već počeo rezervišemo od današnje noći.';

/** "Airbnb, Booking.com"; an unknown code as it came. */
export const channelNames = (channels: readonly string[]): string =>
  channels.map((c) => CHANNEL_LABELS[c as IcalChannel] ?? c).join(', ');

const range = (from: string, to: string) => `${formatDay(from)} – ${formatDay(to)}`;

/** One line of the calendar banner for an open conflict. */
export function conflictText(c: IcalConflict): string {
  const ch = channelNames([c.channel]);
  const where = `${c.unitName}, ${range(c.nightFrom, c.nightTo)}`;
  const number = c.reservationNumber ? ` ${c.reservationNumber}` : '';
  switch (c.kind) {
    case 'cancelled_on_channel':
      return `Otkazano na kanalu? ${ch} više nema rezervaciju${number} (${where}). Proverite na kanalu; ako je otkazana, otkažite i našu rezervaciju, pa zatvorite stavku.`;
    case 'stay':
      return `Moguća dupla rezervacija: ${where} (${ch}). Kod nas te noći drži rezervacija${number}.`;
    case 'type_full':
      return `Moguća dupla rezervacija: ${where} (${ch}). Kod nas za te noći nema slobodne jedinice.`;
    case 'manual_block':
      return `Moguća dupla rezervacija: ${where} (${ch}). Te noći su kod nas ručno blokirane.`;
    case 'rrule_ignored':
      return `Događaj se ponavlja po pravilu koje ne podržavamo (${where}, ${ch}). Blokirana je samo prva pojava; proverite kanal ručno.`;
    case 'channels_overlap':
      return `Moguća dupla rezervacija: ${where} (${ch}). Iste noći je prodao i drugi kanal.`;
  }
}

/** One line of the calendar banner for a feed that is stale or failing; null for any other feed. */
export function feedProblemText(feed: IcalFeed, nowMs: number): string | null {
  if (feed.direction !== 'import') return null;
  const who = `${channelNames([feed.channel])} za ${feed.unitName}`;
  if (showsStale(feed, nowMs) && feed.lastSuccessAt) {
    const minutes = Math.floor((nowMs - Date.parse(feed.lastSuccessAt)) / 60_000);
    const age = minutes >= 60 ? `${Math.floor(minutes / 60)} h` : `${minutes} min`;
    return `${who} nije sinhronizovan ${age} (zastarelo od ${formatDateTime(feed.lastSuccessAt)}).`;
  }
  if (feed.status === 'failing') {
    const why = feed.lastErrorCode ? `: ${FAILURE_LABELS[feed.lastErrorCode] ?? feed.lastErrorCode}` : '';
    return `${who}: povlačenje ne uspeva${why}.`;
  }
  return null;
}

export const WARNING_LABELS: Record<string, string> = {
  rrule_ignored: 'Kanal šalje ponavljajuće događaje. Ne razvijamo ih: blokira se samo prva pojava.',
  transparent_blocked: 'Kanal šalje događaje označene kao slobodne. Ipak ih blokiramo.',
  missing_uid: 'Neki događaji nemaju oznaku (UID); prepoznajemo ih po datumima.',
  bad_event_skipped: 'Neki događaji nisu mogli da se pročitaju i preskočeni su. Dok se to ne reši, ništa se ne oslobađa.',
  utc_converted: 'Vremena u UTC-u preračunata su u datume objekta.',
};

export const FAILURE_LABELS: Record<string, string> = {
  url_invalid: 'adresa nije ispravna',
  scheme_not_https: 'adresa nije https',
  port_not_allowed: 'adresa koristi nedozvoljen port',
  credentials_in_url: 'adresa sadrži korisničko ime ili lozinku',
  dns_failed: 'ime sajta kanala nije moglo da se pronađe',
  address_not_public: 'ime sajta vodi na privatnu ili nedostupnu adresu (proverite DNS filter na mreži)',
  too_many_redirects: 'previše preusmeravanja',
  timeout: 'kanal nije odgovorio na vreme',
  too_large: 'odgovor kanala je prevelik',
  http_status: 'kanal je odbio zahtev (proverite da li link još važi)',
  tls_failed: 'bezbedna veza sa kanalom nije uspela',
  network: 'kanal nije dostupan',
  not_icalendar: 'kanal je vratio nešto što nije kalendar (možda stranicu za prijavu)',
  truncated: 'kalendar kanala je stigao odsečen',
  too_many_events: 'kalendar kanala ima previše događaja',
  // written by the sync job itself (ical-sync.scheduler.ts)
  pull_failed: 'povlačenje nije uspelo zbog neočekivane greške; pokušaćemo ponovo',
  apply_failed: 'kalendar sa kanala je stigao, ali nije mogao da se upiše; pokušaćemo ponovo',
  secret_unavailable: 'sačuvana adresa kalendara ne može da se otvori; unesite adresu ponovo kroz „Promeni adresu“',
};

/** Reasons of a 422 on the url field (the shape check of hotel-api), as the form shows them. */
const URL_REASONS: Record<string, string> = {
  scheme_not_https: 'Adresa mora počinjati sa https://.',
  port_not_allowed: 'Adresa ne sme imati port.',
  credentials_in_url: 'Adresa ne sme sadržati korisničko ime ni lozinku.',
  address_not_public: 'Adresa vodi na privatnu mrežu i ne može se povlačiti.',
  url_invalid: 'Adresa nije ispravna.',
};

export const URL_REQUIRED = 'Unesite adresu kalendara sa kanala.';
export const URL_NOT_HTTPS = 'Adresa mora počinjati sa https://. Adrese sa http:// ne prihvatamo.';
export const UNIT_REQUIRED = 'Izaberite jedinicu.';

const FIELD_FALLBACK: Record<string, string> = {
  unitId: UNIT_REQUIRED,
  channel: 'Izaberite kanal.',
  direction: 'Izaberite smer.',
  url: URL_REASONS.url_invalid,
  enabled: 'Neispravna izmena.',
};

const ICAL_ERRORS: Record<string, string> = {
  ical_feed_not_found: 'Feed ne postoji. Osvežite stranicu.',
  ical_feed_exists: 'Za ovu jedinicu i kanal već postoji feed.',
  ical_feed_paused: 'Feed je pauziran. Prvo ga nastavite.',
  ical_pull_in_progress: 'Povlačenje ovog feed-a je u toku. Pokušajte ponovo za nekoliko sekundi.',
  ical_refresh_too_soon: 'Feed je upravo osvežen. Pokušajte ponovo za {seconds} s.',
  ical_refresh_too_soon_plain: 'Feed je upravo osvežen. Pokušajte ponovo za kratko vreme.',
  ical_export_unavailable: EXPORT_LATER_HELP,
  ical_feed_not_export: 'Samo feed za izvoz ima link.',
  hub_not_paired: 'Instalacija nije povezana sa hubom.',
};

/** The text for any error of the iCal screens; the URL is never part of it. */
export function icalErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'ical_refresh_too_soon') {
      const s = err.details?.retryAfterSeconds;
      return typeof s === 'number' ? ICAL_ERRORS.ical_refresh_too_soon.replace('{seconds}', String(s)) : ICAL_ERRORS.ical_refresh_too_soon_plain;
    }
    const own = ICAL_ERRORS[err.code];
    if (own) return own;
  }
  return messageFor(err);
}

/** The field a 422 names, with the text for it; null for any other error. */
export function icalFieldError(err: unknown): { field: string; text: string } | null {
  if (!(err instanceof ApiError) || err.code !== 'validation_failed') return null;
  const field = err.details?.field;
  if (typeof field !== 'string') return null;
  if (field === 'url') {
    const reason = err.details?.reason;
    return { field, text: (typeof reason === 'string' && URL_REASONS[reason]) || FIELD_FALLBACK.url };
  }
  return { field, text: FIELD_FALLBACK[field] ?? messageFor(err) };
}

/** What the person typed, checked before it is sent: webcal:// is https:// for the API. */
export function checkUrlInput(raw: string): string | null {
  const v = raw.trim();
  if (!v) return URL_REQUIRED;
  return /^(https|webcal):\/\//i.test(v) ? null : URL_NOT_HTTPS;
}

export interface ChannelGuide {
  channel: IcalChannel;
  /** True only after the owner confirmed the text on a real account. Nothing is confirmed yet (plan 4i, "Pre početka"). */
  verified: boolean;
  summary: string;
  points: string[];
}

export const UNVERIFIED = 'Neprovereno za vaš nalog';

export const GUIDES: ChannelGuide[] = [
  {
    channel: 'airbnb',
    verified: false,
    summary: 'Uvoz i izvoz rade po oglasu: svaka jedinica ima svoj oglas i svoj feed.',
    points: [
      'Airbnb povlači naš link otprilike na 3 sata, u praksi na 1,5 do 2 sata. Ručno osvežavanje postoji u Airbnb nalogu.',
      'Link mora da se završava na .ics. Naš se završava.',
      'Airbnb uvozi rezervacije do 2 godine unapred.',
      'Adresu kalendara oglasa (izvoz sa Airbnb-a) nalepite ovde u novi feed za tu jedinicu.',
    ],
  },
  {
    channel: 'booking',
    verified: false,
    summary: 'U ekstraneti: Rates & Availability, pa Calendar, pa Sync calendars.',
    points: [
      'Opcija ne postoji kod svih objekata. Prema jednom tekstu pomoći radi samo uz najviše 20 tipova soba i jednu jedinicu po tipu.',
      'Meni se razlikuje po verziji ekstraneta; ako ga ne nađete, pitajte Booking.com podršku.',
      'Ne znamo koliko često Booking.com povlači naš link.',
    ],
  },
  {
    channel: 'vrbo',
    verified: false,
    summary: 'Zvanično uputstvo postoji samo za partnere koji rade na Vrbo kontrolnoj tabli.',
    points: ['Ne važi za rad preko softvera treće strane. Ako ne radite na Vrbo kontrolnoj tabli, ne računajte na iCal.'],
  },
  {
    channel: 'expedia',
    verified: false,
    summary: 'Za hotelske partnere u Expedia Partner Central iCal podrška nije potvrđena.',
    points: ['Proverite sa Expedia podrškom pre nego što se oslonite na ovo; ako opcija ne postoji, potreban je channel manager.'],
  },
];
