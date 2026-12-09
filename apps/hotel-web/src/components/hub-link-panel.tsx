'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { hubLinkReason, hubMessageFor, type HubStatus } from '@/lib/hub-messages';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { TextField } from './form-fields';

/** Pairing with hotel-hub (owner) and the state of the link (owner and manager). */
export function HubLinkPanel() {
  const role = useRole();
  const [status, setStatus] = useState<HubStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hubUrl, setHubUrl] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const allowed = role !== null && SETTINGS_ROLES.has(role);

  const load = useCallback(async () => {
    try {
      setStatus(await api<HubStatus>('/hub/status'));
      setError(null);
    } catch (err) {
      setError(hubMessageFor(err));
    }
  }, []);

  useEffect(() => {
    if (allowed) void load();
  }, [allowed, load]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const body = { hubUrl: hubUrl.trim(), code: code.trim() };
    // The code is good for one pairing: the form forgets it as soon as it is sent.
    setCode('');
    try {
      const { tenantSlug } = await api<{ tenantSlug: string }>('/hub/pair', send('POST', body));
      setNotice(`Instalacija je uparena sa hubom (${tenantSlug}).`);
      await load();
    } catch (err) {
      setError(hubMessageFor(err));
    } finally {
      setBusy(false);
    }
  }

  if (role !== null && !allowed) return <p className="muted">Veza sa hubom je podešavanje samo za vlasnika i menadžera.</p>;
  if (!allowed) return <p className="muted">Učitavanje…</p>;

  return (
    <section aria-labelledby="hub-title" className="stack">
      <h2 id="hub-title">Veza sa hubom</h2>
      <p className="help">
        Hub objavljuje sajt i prima zahteve gostiju. Instalacija sama otvara vezu ka hubu, pa ne traži otvorene portove.
      </p>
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
      {!status && !error && <p className="muted">Učitavanje…</p>}
      {status && (
        <div className="card" aria-live="polite">
          {!status.paired && <p>Nije povezano: instalacija još nije uparena sa hubom.</p>}
          {status.paired && status.connected && (
            <p>
              <strong>Povezano</strong> sa hubom {status.hubUrl} ({status.tenantSlug}).
            </p>
          )}
          {status.paired && !status.connected && (
            <p>
              <strong>Nije povezano.</strong> {hubLinkReason(status.lastError) || 'Povezivanje je u toku.'}
            </p>
          )}
          {status.paired && (
            <p className="muted">
              Poruka na čekanju: {status.pending}. Odbijenih poruka: {status.failed}.
            </p>
          )}
        </div>
      )}
      {role === 'owner' && (
        <form className="stack" onSubmit={(e) => void submit(e)}>
          <h3>{status?.paired ? 'Upari ponovo' : 'Upari sa hubom'}</h3>
          <TextField
            id="hub-url"
            label="Adresa huba"
            help="Npr. http://192.168.1.199:4210"
            value={hubUrl}
            onChange={setHubUrl}
            maxLength={500}
            autoComplete="url"
          />
          <TextField
            id="hub-code"
            label="Kod za uparivanje"
            help="Jednokratni kod koji ste dobili od nas."
            value={code}
            onChange={setCode}
            maxLength={100}
            autoComplete="off"
          />
          <div className="row">
            <button type="submit" disabled={busy || !hubUrl.trim() || !code.trim()}>
              Upari
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
