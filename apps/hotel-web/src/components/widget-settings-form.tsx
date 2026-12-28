'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { GUARANTEE_LABELS, requestsMessage } from '@/lib/requests-messages';
import { GUARANTEES, type Guarantee, type OnlineSettings } from '@/lib/requests-types';
import { useLicenceAccess } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { TextField } from './form-fields';

/**
 * Online booking settings (owner and manager): the guarantees a confirm may
 * choose, the two deadlines of a request, the sites allowed to embed the
 * widget and the public key the website, widget and API use.
 */
export function WidgetSettingsForm() {
  const role = useRole();
  const allowed = role !== null && SETTINGS_ROLES.has(role);
  // Saving and a new public key are class B; the settings stay readable after expiry (widget.view).
  const licence = useLicenceAccess();
  const readOnly = licence.mode !== 'full' || licence.lock !== null;
  const [settings, setSettings] = useState<OnlineSettings | null>(null);
  const [options, setOptions] = useState<Guarantee[]>([]);
  const [reply, setReply] = useState('');
  const [expire, setExpire] = useState('');
  const [origins, setOrigins] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function show(s: OnlineSettings) {
    setSettings(s);
    setOptions(s.guaranteeOptions);
    setReply(String(s.requestReplyHours));
    setExpire(String(s.requestExpireHours));
    setOrigins(s.allowedOrigins.join('\n'));
  }

  useEffect(() => {
    if (!allowed) return;
    api<OnlineSettings>('/settings/online')
      .then(show)
      .catch((err) => setError(requestsMessage(err)));
  }, [allowed]);

  async function run(action: () => Promise<OnlineSettings>, done: string) {
    if (busy || readOnly) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      show(await action());
      setNotice(done);
    } catch (err) {
      setError(requestsMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    const body = {
      // In the order of GUARANTEES, whatever order they were ticked in.
      guaranteeOptions: GUARANTEES.filter((g) => options.includes(g)),
      requestReplyHours: Number(reply),
      requestExpireHours: Number(expire),
      allowedOrigins: origins
        .split('\n')
        .map((o) => o.trim())
        .filter(Boolean),
    };
    void run(() => api<OnlineSettings>('/settings/online', send('PUT', body)), 'Sačuvano.');
  }

  if (role !== null && !allowed) return <p className="muted">Online rezervacije podešavaju vlasnik i menadžer.</p>;
  if (!settings) {
    return error ? (
      <p role="alert" className="error">
        {error}
      </p>
    ) : (
      <p className="muted">Učitavanje…</p>
    );
  }

  return (
    <form className="stack" onSubmit={save}>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      <fieldset>
        <legend>Garancije koje recepcija nudi pri potvrdi</legend>
        {GUARANTEES.map((g) => (
          <label key={g} className="choice">
            <input
              type="checkbox"
              checked={options.includes(g)}
              onChange={(e) => setOptions(e.target.checked ? [...options, g] : options.filter((x) => x !== g))}
            />
            {GUARANTEE_LABELS[g]}
          </label>
        ))}
      </fieldset>
      <TextField id="reply-hours" label="Rok za odgovor (sati)" help="Posle ovoliko sati gost dobija poruku da još obrađujemo upit, a zahtev se ističe kao zakasneo." value={reply} onChange={setReply} inputMode="numeric" maxLength={3} />
      <TextField id="expire-hours" label="Rok isteka (sati)" help="Posle ovoliko sati zahtev bez odgovora ističe i gost dobija poruku." value={expire} onChange={setExpire} inputMode="numeric" maxLength={3} />
      <div className="field">
        <label htmlFor="allowed-origins">Dozvoljene adrese sajtova</label>
        <textarea
          id="allowed-origins"
          rows={4}
          value={origins}
          onChange={(e) => setOrigins(e.target.value)}
          aria-describedby="allowed-origins-help"
        />
        <p id="allowed-origins-help" className="help">
          Sajtovi na kojima stoji naš widget, svaki u svom redu, npr. https://www.hotel.rs. Sajt koji pravimo u hubu ne treba navoditi.
        </p>
      </div>
      <TextField
        id="public-key"
        label="Javni ključ"
        help="Ključ nije tajna: stoji u kodu widgeta. Novi ključ gasi stari čim hub dobije podešavanja."
        value={settings.publicKey ?? 'Nastaje pri prvom čuvanju.'}
        onChange={() => undefined}
        readOnly
        selectOnFocus
      />
      {readOnly && <p className="muted">{`${licenceBlockedBy(licence.mode, licence.lock, licence.hardLock)}: online rezervacije su samo za pregled.`}</p>}
      <div className="row">
        <button type="submit" disabled={busy || readOnly || options.length === 0}>
          Sačuvaj
        </button>
        {settings.publicKey && (
          <button
            type="button"
            disabled={busy || readOnly}
            onClick={() => void run(() => api<OnlineSettings>('/settings/online/rotate-key', send('POST')), 'Napravljen je novi javni ključ.')}
          >
            Napravi novi ključ
          </button>
        )}
      </div>
    </form>
  );
}
