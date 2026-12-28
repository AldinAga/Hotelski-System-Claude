'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { SelectField, TextField } from '@/components/form-fields';
import { ApiError, api, send } from '@/lib/api';
import {
  MAX_VAT_RATES,
  NO_SHOW_CHARGES,
  TOURIST_TAX_MODES,
  TOURIST_TAX_ON_RECEIPT,
  formatPercent,
  parsePercent,
  type BusinessSettings,
  type TouristTaxMode,
} from '@/lib/business';
import { formatAmountInput, parseRsd } from '@/lib/format';
import { licenceBlockedBy } from '@/lib/licence-texts';
import { messageFor } from '@/lib/messages';
import { useLicenceAccess } from '@/lib/use-read-only';
import { useCanChangeSettings, useRole } from '@/lib/use-role';
import { TrainingModeToggle } from '@/components/training-mode-toggle';

/** The API's own rule for the automatic close time (hotel-api settings.service.ts); 24:00 does not exist. */
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The API's upper bound for the tourist tax (hotel-api settings.service.ts, CHECK in 0040): 1.000.000,00 RSD. */
const MAX_TOURIST_TAX_MINOR = 100_000_000;

type Errors = Partial<Record<'autoCloseTime' | 'accommodationVatBp' | 'newRate' | 'touristTaxAmountMinor', string>>;

export default function BusinessSettingsPage() {
  const canChange = useCanChangeSettings();
  const role = useRole();
  const licence = useLicenceAccess();
  // A revoked installation can still be VALID (mode full); the guard refuses settings.manage all the same.
  const locked = licence.mode !== 'full' || licence.lock !== null;
  const [loaded, setLoaded] = useState(false);
  const [autoCloseTime, setAutoCloseTime] = useState('');
  const [noShowCharge, setNoShowCharge] = useState<BusinessSettings['noShowCharge']>('none');
  const [vat, setVat] = useState('');
  const [rates, setRates] = useState<number[]>([]);
  const [newRate, setNewRate] = useState('');
  const [taxMode, setTaxMode] = useState<TouristTaxMode>('none');
  const [taxAmount, setTaxAmount] = useState('');
  const [taxOnReceipt, setTaxOnReceipt] = useState<BusinessSettings['touristTaxOnReceipt']>('line');
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  function show(s: BusinessSettings) {
    setAutoCloseTime(s.autoCloseTime ?? '');
    setNoShowCharge(s.noShowCharge);
    setVat(s.accommodationVatBp === null ? '' : formatPercent(s.accommodationVatBp));
    setRates(s.vatRatesBp);
    setNewRate('');
    setTaxMode(s.touristTaxMode);
    setTaxAmount(s.touristTaxAmountMinor === null ? '' : formatAmountInput(s.touristTaxAmountMinor));
    setTaxOnReceipt(s.touristTaxOnReceipt);
    setErrors({});
    setLoaded(true);
  }

  useEffect(() => {
    let live = true;
    api<BusinessSettings>('/settings/business')
      .then((s) => {
        if (live) show(s);
      })
      .catch((err: unknown) => {
        if (live) setError(messageFor(err));
      });
    return () => {
      live = false;
    };
  }, []);

  /** Moves the typed rate into the list, or says why it cannot go there. */
  function addRate() {
    const bp = parsePercent(newRate);
    if (bp === null) {
      setErrors((e) => ({ ...e, newRate: 'Upišite stopu od 0 do 100 %, na primer 20 ili 10,5.' }));
      return;
    }
    if (rates.includes(bp)) {
      setErrors((e) => ({ ...e, newRate: 'Ta stopa je već na spisku.' }));
      return;
    }
    if (rates.length >= MAX_VAT_RATES) {
      setErrors((e) => ({ ...e, newRate: `Na spisku može biti najviše ${MAX_VAT_RATES} stopa.` }));
      return;
    }
    setRates([...rates, bp]);
    setNewRate('');
    setErrors((e) => ({ ...e, newRate: undefined }));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current || locked) return;

    const next: Errors = {};
    if (autoCloseTime !== '' && !TIME.test(autoCloseTime)) {
      next.autoCloseTime = 'Upišite vreme od 00:00 do 23:59, na primer 03:00. Za ručno zatvaranje ostavite polje prazno.';
    }
    const vatBp = vat.trim() === '' ? null : parsePercent(vat);
    if (vat.trim() !== '' && vatBp === null) next.accommodationVatBp = 'Upišite stopu od 0 do 100 %, na primer 10 ili 10,5.';
    if (newRate.trim() !== '') next.newRate = 'Dodajte stopu dugmetom „Dodaj stopu“ ili obrišite polje.';
    const taxMinor = taxAmount.trim() === '' ? null : parseRsd(taxAmount);
    if (taxAmount.trim() !== '' && (taxMinor === null || taxMinor < 1 || taxMinor > MAX_TOURIST_TAX_MINOR)) {
      next.touristTaxAmountMinor = 'Upišite iznos u dinarima, na primer 150 ili 150,50.';
    } else if (taxMode !== 'none' && taxMinor === null) {
      next.touristTaxAmountMinor = 'Upišite iznos boravišne takse ili izaberite „Bez takse“.';
    }
    setErrors(next);
    const first = (['autoCloseTime', 'accommodationVatBp', 'newRate', 'touristTaxAmountMinor'] as const).find((k) => next[k]);
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await api<BusinessSettings>(
        '/settings/business',
        send('PUT', {
          autoCloseTime: autoCloseTime === '' ? null : autoCloseTime,
          noShowCharge,
          accommodationVatBp: vatBp,
          vatRatesBp: rates,
          touristTaxMode: taxMode,
          touristTaxAmountMinor: taxMinor,
          touristTaxOnReceipt: taxOnReceipt,
        }),
      );
      show(saved);
      setNotice('Podešavanja su sačuvana.');
    } catch (err) {
      setError(messageFor(err));
      // The API names the field it refused: mark that one as well.
      const field = err instanceof ApiError && err.code === 'validation_failed' ? err.details?.field : null;
      if (field === 'autoCloseTime' || field === 'accommodationVatBp' || field === 'touristTaxAmountMinor') {
        const refused: Errors = {};
        refused[field] = messageFor(err);
        setErrors(refused);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="settings-page">
      <h1 tabIndex={-1}>Poslovanje</h1>
      {!canChange ? (
        <p className="muted">Podešavanja poslovanja menjaju vlasnik i menadžer.</p>
      ) : (
        <>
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
          {locked && <p className="muted">{`${licenceBlockedBy(licence.mode, licence.lock, licence.hardLock)}: podešavanja su samo za pregled.`}</p>}

          {loaded && (
            <form className="card stack" noValidate aria-label="Podešavanja poslovanja" onSubmit={(e) => void save(e)}>
              <fieldset className="fieldset" disabled={locked || busy}>
                <legend>Zatvaranje dana</legend>
                <TextField
                  id="autoCloseTime"
                  label="Vreme automatskog zatvaranja"
                  value={autoCloseTime}
                  onChange={setAutoCloseTime}
                  inputMode="numeric"
                  maxLength={5}
                  placeholder="03:00"
                  help="Vreme je sledećeg kalendarskog dana posle poslovnog dana: dan 12.11. se zatvara 13.11. u to vreme. Upišite rano jutro, na primer 03:00. Prazno polje znači da dan zatvarate ručno."
                  error={errors.autoCloseTime}
                />
                <SelectField
                  id="noShowCharge"
                  label="Kad gost ne dođe"
                  value={noShowCharge}
                  onChange={(v) => setNoShowCharge(v as BusinessSettings['noShowCharge'])}
                  options={NO_SHOW_CHARGES}
                />
              </fieldset>

              <fieldset className="fieldset" disabled={locked || busy}>
                <legend>PDV</legend>
                <TextField
                  id="accommodationVatBp"
                  label="PDV stopa smeštaja (%)"
                  value={vat}
                  onChange={setVat}
                  inputMode="decimal"
                  placeholder="10"
                  help="Prazno polje znači da se PDV smeštaja ne prikazuje."
                  error={errors.accommodationVatBp}
                />

                <div className="field">
                  <span className="field-label" id="vatRates-label">
                    Dozvoljene stope za zaduženja (%)
                  </span>
                  {rates.length === 0 ? (
                    <p className="muted">Nijedna stopa nije dodata.</p>
                  ) : (
                    <ul className="chips" aria-labelledby="vatRates-label">
                      {rates.map((bp) => (
                        <li key={bp} className="chip">
                          <span>{`${formatPercent(bp)} %`}</span>
                          <button
                            type="button"
                            className="chip-remove"
                            aria-label={`Ukloni stopu ${formatPercent(bp)} %`}
                            onClick={() => setRates(rates.filter((r) => r !== bp))}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="row">
                  <div className="grow">
                    <TextField
                      id="newRate"
                      label="Nova stopa (%)"
                      value={newRate}
                      onChange={(v) => {
                        setNewRate(v);
                        setErrors((e) => ({ ...e, newRate: undefined }));
                      }}
                      inputMode="decimal"
                      placeholder="20"
                      onEnter={addRate}
                      error={errors.newRate}
                    />
                  </div>
                  <button type="button" className="secondary" onClick={addRate}>
                    Dodaj stopu
                  </button>
                </div>
              </fieldset>

              <fieldset className="fieldset" disabled={locked || busy}>
                <legend>Boravišna taksa</legend>
                <p className="muted">
                  Taksu plaćaju odrasli gosti. Recepcija je ručno upisuje na račun gosta kao zaduženje „Boravišna taksa“; program je ne knjiži sam.
                </p>
                <SelectField
                  id="touristTaxMode"
                  label="Način obračuna"
                  value={taxMode}
                  onChange={(v) => setTaxMode(v as TouristTaxMode)}
                  options={TOURIST_TAX_MODES}
                />
                <TextField
                  id="touristTaxAmountMinor"
                  label="Iznos (RSD)"
                  value={taxAmount}
                  onChange={(v) => {
                    setTaxAmount(v);
                    setErrors((e) => ({ ...e, touristTaxAmountMinor: undefined }));
                  }}
                  inputMode="decimal"
                  help="Iznos iz odluke vaše opštine: po gostu za svaku noć ili jednom za ceo boravak, prema načinu obračuna."
                  error={errors.touristTaxAmountMinor}
                />
                <SelectField
                  id="touristTaxOnReceipt"
                  label="Prikaz na računu"
                  value={taxOnReceipt}
                  onChange={(v) => setTaxOnReceipt(v as BusinessSettings['touristTaxOnReceipt'])}
                  options={TOURIST_TAX_ON_RECEIPT}
                  help="„Van računa“: na računu gosta taksa stoji odvojeno, ispod ukupnog iznosa. Izmena važi za dokumente izdate posle čuvanja; već izdati računi ostaju kakvi su izdati."
                />
              </fieldset>

              <button type="submit" disabled={locked || busy}>
                Sačuvaj
              </button>
            </form>
          )}
          {/* Training mode is the owner's alone (PUT /settings/training-mode); its own form, so a manager's save never touches it. */}
          {role === 'owner' ? (
            <TrainingModeToggle locked={locked} />
          ) : (
            <p className="muted">Test režim (obuka) uključuje i isključuje samo vlasnik.</p>
          )}
        </>
      )}
    </main>
  );
}
