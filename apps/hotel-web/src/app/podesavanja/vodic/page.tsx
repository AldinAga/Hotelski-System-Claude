'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { portalMessage } from '@/lib/portal-messages';
import type { GuideText, PortalSettings } from '@/lib/portal-types';
import { useLicenceAccess } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';

const FIELDS = [
  { key: 'guide', lang: 'sr', label: 'Vodič (srpski)' },
  { key: 'guide', lang: 'en', label: 'Vodič (engleski)' },
  { key: 'houseRules', lang: 'sr', label: 'Kućni red (srpski)' },
  { key: 'houseRules', lang: 'en', label: 'Kućni red (engleski)' },
] as const;

type Texts = Record<string, string>;
const idOf = (f: (typeof FIELDS)[number]) => `${f.key}-${f.lang}`;

/**
 * What the guest portal shows (hotel.guest_portal, owner and manager): the
 * guide to the stay and the house rules the guest accepts at online check-in,
 * in Serbian and English. A guest whose language is missing reads English.
 * Links already sent keep the text they were sent with.
 */
export default function GuideSettingsPage() {
  const role = useRole();
  const allowed = role !== null && SETTINGS_ROLES.has(role);
  // PUT /settings/portal is class B; the texts stay readable after expiry (portal.view).
  const licence = useLicenceAccess();
  const readOnly = licence.mode !== 'full' || licence.lock !== null;
  const [texts, setTexts] = useState<Texts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function show(s: PortalSettings) {
    setTexts(Object.fromEntries(FIELDS.map((f) => [idOf(f), s[f.key][f.lang] ?? ''])));
  }

  useEffect(() => {
    if (!allowed) return;
    api<PortalSettings>('/settings/portal')
      .then(show)
      .catch((err) => setError(portalMessage(err)));
  }, [allowed]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!texts || busy || readOnly) return;
    const pick = (key: 'guide' | 'houseRules'): GuideText =>
      Object.fromEntries(FIELDS.filter((f) => f.key === key).map((f) => [f.lang, texts[idOf(f)]]));
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      show(await api<PortalSettings>('/settings/portal', send('PUT', { guide: pick('guide'), houseRules: pick('houseRules') })));
      setNotice('Sačuvano. Novi linkovi za online prijavu nose ovaj tekst.');
    } catch (err) {
      setError(portalMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="wide">
      <h1>Vodič za goste</h1>
      {role !== null && !allowed ? (
        <p className="muted">Vodič i kućni red podešavaju vlasnik i menadžer.</p>
      ) : !texts ? (
        error ? (
          <p role="alert" className="error">
            {error}
          </p>
        ) : (
          <p className="muted">Učitavanje…</p>
        )
      ) : (
        <form className="card stack" onSubmit={(e) => void save(e)}>
          <p className="help">Gost vidi ovaj tekst u portalu za online prijavu. Kućni red prihvata pre slanja prijave.</p>
          {FIELDS.map((f) => (
            <label key={idOf(f)} className="stack">
              <span>{f.label}</span>
              <textarea
                rows={6}
                maxLength={20_000}
                value={texts[idOf(f)]}
                onChange={(e) => setTexts({ ...texts, [idOf(f)]: e.target.value })}
              />
            </label>
          ))}
          {readOnly && <p className="muted">{`${licenceBlockedBy(licence.mode, licence.lock, licence.hardLock)}: vodič i kućni red su samo za pregled.`}</p>}
          <div className="row">
            <button type="submit" disabled={busy || readOnly}>
              Sačuvaj
            </button>
          </div>
          {notice && (
            <p role="status" className="help">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </form>
      )}
    </main>
  );
}
