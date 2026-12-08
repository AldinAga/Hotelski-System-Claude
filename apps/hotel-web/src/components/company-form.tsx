'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, navigation, send } from '@/lib/api';
import { messageFor } from '@/lib/messages';
import type { Company } from '@/lib/types';
import { useLicenceMode } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { SelectField, TextField } from './form-fields';

interface Values {
  name: string;
  pib: string;
  registryNo: string;
  address: string;
  city: string;
  country: string;
  email: string;
  paymentTermsDays: string;
  sefEnabled: boolean;
  note: string;
}

const EMPTY: Values = {
  name: '',
  pib: '',
  registryNo: '',
  address: '',
  city: '',
  country: 'RS',
  email: '',
  paymentTermsDays: '15',
  sefEnabled: false,
  note: '',
};

function valuesOf(c: Company): Values {
  return {
    name: c.name,
    pib: c.pib ?? '',
    registryNo: c.registryNo ?? '',
    address: c.address ?? '',
    city: c.city ?? '',
    country: c.country,
    email: c.email ?? '',
    paymentTermsDays: String(c.paymentTermsDays),
    sefEnabled: c.sefEnabled,
    note: c.note ?? '',
  };
}

const orNull = (s: string) => (s.trim() === '' ? null : s.trim());

/**
 * The body of POST and PUT /companies. PUT replaces the whole company: every
 * field is sent, so an edit never resets the payment term or the SEF flag.
 */
function bodyOf(v: Values) {
  return {
    name: v.name.trim(),
    pib: orNull(v.pib),
    registryNo: orNull(v.registryNo),
    address: orNull(v.address),
    city: orNull(v.city),
    country: v.country.trim().toUpperCase(),
    email: orNull(v.email),
    paymentTermsDays: Number(v.paymentTermsDays),
    sefEnabled: v.sefEnabled,
    note: orNull(v.note),
  };
}

/** `id` is a company id, or "nova" for a new company. */
export function CompanyForm({ id }: { id: string }) {
  const isNew = id === 'nova';
  const role = useRole();
  const licence = useLicenceMode();
  const canManage = role === null || SETTINGS_ROLES.has(role);
  const [values, setValues] = useState<Values>(EMPTY);
  const [company, setCompany] = useState<Company | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'name' | 'pib' | 'country' | 'paymentTermsDays', string>>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (isNew) return;
    let live = true;
    api<Company>(`/companies/${id}`)
      .then((c) => {
        if (!live) return;
        setCompany(c);
        setValues(valuesOf(c));
      })
      .catch((err: unknown) => {
        if (live) setError(messageFor(err));
      });
    return () => {
      live = false;
    };
  }, [id, isNew]);

  const set = <K extends keyof Values>(key: K) => (value: Values[K]) => setValues((v) => ({ ...v, [key]: value }));
  const disabled = busy || licence !== 'full' || !canManage || (!isNew && company?.active === false);

  function check(): typeof fieldErrors {
    const errors: typeof fieldErrors = {};
    if (!values.name.trim()) errors.name = 'Unesite naziv firme.';
    const country = values.country.trim();
    if (!/^[A-Za-z]{2}$/.test(country)) errors.country = 'Država je oznaka od dva slova, na primer RS.';
    const pib = values.pib.trim();
    if (pib && !/^\d{9}$/.test(pib)) errors.pib = 'PIB mora imati tačno 9 cifara.';
    else if (!pib && country.toUpperCase() === 'RS') errors.pib = 'PIB je obavezan za firmu iz Srbije.';
    const terms = Number(values.paymentTermsDays);
    if (values.paymentTermsDays.trim() === '' || !Number.isInteger(terms) || terms < 0 || terms > 365) {
      errors.paymentTermsDays = 'Rok plaćanja je ceo broj dana od 0 do 365.';
    }
    return errors;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    setNotice(null);
    setError(null);
    const errors = check();
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (isNew) {
        await api<Company>('/companies', send('POST', bodyOf(values)));
        // Stays busy while the browser leaves the page: a second click must not create a second firm.
        navigation.go('/firme');
        return;
      }
      const saved = await api<Company>(`/companies/${id}`, send('PUT', bodyOf(values)));
      setCompany(saved);
      setValues(valuesOf(saved));
      setNotice('Firma je sačuvana.');
    } catch (err) {
      setError(messageFor(err));
    }
    inFlight.current = false;
    setBusy(false);
  }

  async function deactivate() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const saved = await api<Company>(`/companies/${id}/deactivate`, send('POST'));
      setCompany(saved);
      setConfirmingOff(false);
      setNotice('Firma je deaktivirana.');
    } catch (err) {
      setError(messageFor(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <main>
      <p>
        <a href="/firme">‹ Firme</a>
      </p>
      <h1 tabIndex={-1}>{isNew ? 'Nova firma' : (company?.name ?? 'Firma')}</h1>
      {company && !company.active && <p className="badge company-inactive">Neaktivna</p>}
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
      {!isNew && !company && !error && <p className="muted">Učitavanje…</p>}
      {!canManage && <p className="help">Firme menja vlasnik ili menadžer.</p>}
      {company && !company.active && <p className="help">Deaktivirana firma ne može se dodeliti novoj rezervaciji. Postojeće rezervacije je zadržavaju.</p>}

      {(isNew || company) && (
        <form className="stack" noValidate aria-busy={busy} onSubmit={(e) => void submit(e)}>
          <TextField id="company-name" label="Naziv" value={values.name} onChange={set('name')} maxLength={200} required disabled={disabled} error={fieldErrors.name} />
          <TextField
            id="company-pib"
            label="PIB"
            value={values.pib}
            onChange={set('pib')}
            inputMode="numeric"
            maxLength={20}
            disabled={disabled}
            help="9 cifara sa ispravnom kontrolnom cifrom. Isto važi i za stranu firmu koja ima PIB; strana firma ga može izostaviti."
            error={fieldErrors.pib}
          />
          <TextField id="company-registry" label="Matični broj" value={values.registryNo} onChange={set('registryNo')} maxLength={50} disabled={disabled} />
          <TextField id="company-address" label="Adresa" value={values.address} onChange={set('address')} maxLength={200} disabled={disabled} />
          <TextField id="company-city" label="Mesto" value={values.city} onChange={set('city')} maxLength={100} disabled={disabled} />
          <TextField
            id="company-country"
            label="Država"
            value={values.country}
            onChange={set('country')}
            maxLength={2}
            disabled={disabled}
            help="Dvoslovna oznaka, na primer RS."
            error={fieldErrors.country}
          />
          <TextField id="company-email" label="E-adresa" value={values.email} onChange={set('email')} inputMode="email" maxLength={254} disabled={disabled} />
          <TextField
            id="company-terms"
            label="Rok plaćanja (dani)"
            value={values.paymentTermsDays}
            onChange={set('paymentTermsDays')}
            inputMode="numeric"
            maxLength={3}
            disabled={disabled}
            error={fieldErrors.paymentTermsDays}
          />
          <SelectField
            id="company-sef"
            label="Slanje na SEF"
            value={values.sefEnabled ? 'yes' : 'no'}
            onChange={(v) => set('sefEnabled')(v === 'yes')}
            options={[
              { value: 'no', label: 'Isključeno' },
              { value: 'yes', label: 'Uključeno' },
            ]}
            disabled={disabled}
          />
          <div className="field">
            <label htmlFor="company-note">Napomena</label>
            <textarea id="company-note" value={values.note} maxLength={2000} rows={3} disabled={disabled} onChange={(e) => set('note')(e.target.value)} />
          </div>
          <div className="row">
            <button type="submit" disabled={disabled}>
              {isNew ? 'Dodaj firmu' : 'Sačuvaj'}
            </button>
            {!isNew && company?.active && canManage && !confirmingOff && (
              <button type="button" className="danger" disabled={busy || licence !== 'full'} onClick={() => setConfirmingOff(true)}>
                Deaktiviraj
              </button>
            )}
          </div>
          {confirmingOff && (
            <div className="stack">
              <span>Firma više neće moći da se dodeli rezervaciji. Nastaviti?</span>
              <div className="row">
                <button type="button" className="danger" disabled={busy} onClick={() => void deactivate()}>
                  Da, deaktiviraj
                </button>
                <button type="button" className="secondary" onClick={() => setConfirmingOff(false)}>
                  Ne
                </button>
              </div>
            </div>
          )}
        </form>
      )}
    </main>
  );
}
