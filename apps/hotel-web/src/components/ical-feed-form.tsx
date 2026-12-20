'use client';

import { useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import {
  CHANNEL_LABELS,
  SHARED_TYPE_NOTE,
  UNIT_REQUIRED,
  checkUrlInput,
  icalErrorMessage,
  icalFieldError,
} from '@/lib/ical-messages';
import { ICAL_CHANNELS, type IcalChannel, type IcalCreated, type IcalFeed } from '@/lib/ical-types';
import type { Unit } from '@/lib/types';
import { SelectField } from './form-fields';
import { Modal } from './modal';

interface Props {
  units: Unit[];
  /** Set: only the address of this import feed is changed (PATCH). Not set: a new import feed (POST). */
  feed?: IcalFeed;
  onClose: () => void;
  onDone: (created: IcalCreated | null) => Promise<void>;
}

/**
 * New import feed, or a new address for one. The address is a secret of the installation: the field starts
 * empty even when editing (the API never returns it), and the text is not kept anywhere but this field.
 */
export function IcalFeedForm({ units, feed, onClose, onDone }: Props) {
  const active = units.filter((u) => u.active);
  const [unitId, setUnitId] = useState('');
  const [channel, setChannel] = useState<IcalChannel>('airbnb');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const unit = active.find((u) => u.id === unitId);
  const sharedType = !!unit && unit.unitTypeId !== null && active.filter((u) => u.unitTypeId === unit.unitTypeId).length > 1;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    const errors: Record<string, string> = {};
    if (!feed && !unitId) errors.unitId = UNIT_REQUIRED;
    const urlProblem = checkUrlInput(url);
    if (urlProblem) errors.url = urlProblem;
    setFieldErrors(errors);
    setError(null);
    if (Object.keys(errors).length > 0) return;

    setBusy(true);
    try {
      const value = url.trim();
      if (feed) {
        await api<IcalFeed>(`/ical/feeds/${feed.id}`, send('PATCH', { url: value }));
        await onDone(null);
      } else {
        const created = await api<IcalCreated>('/ical/feeds', send('POST', { unitId, direction: 'import', channel, url: value }));
        await onDone(created);
      }
    } catch (err) {
      const field = icalFieldError(err);
      if (field) setFieldErrors({ [field.field]: field.text });
      else setError(icalErrorMessage(err));
      setBusy(false);
    }
  }

  const title = feed ? `Nova adresa: ${feed.unitName}, ${CHANNEL_LABELS[feed.channel]}` : 'Novi iCal feed';
  return (
    <Modal title={title} onClose={onClose} busy={busy}>
      <form className="stack" noValidate onSubmit={(e) => void submit(e)}>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {!feed && (
          <>
            <SelectField
              id="ical-unit"
              label="Jedinica"
              value={unitId}
              onChange={setUnitId}
              options={[{ value: '', label: 'Izaberite jedinicu' }, ...active.map((u) => ({ value: u.id, label: u.name }))]}
              help={sharedType ? SHARED_TYPE_NOTE : undefined}
              error={fieldErrors.unitId}
            />
            <SelectField
              id="ical-channel"
              label="Kanal"
              value={channel}
              onChange={(v) => setChannel(v as IcalChannel)}
              options={ICAL_CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] }))}
              error={fieldErrors.channel}
            />
          </>
        )}
        <div className="field">
          <label htmlFor="ical-url">Adresa kalendara sa kanala</label>
          <input
            id="ical-url"
            name="ical-url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://…"
            autoComplete="off"
            spellCheck={false}
            aria-required
            aria-describedby={`ical-url-help${fieldErrors.url ? ' ical-url-error' : ''}`}
            aria-invalid={fieldErrors.url ? true : undefined}
          />
          <p id="ical-url-help" className="help">
            Kopirajte link izvoza kalendara iz naloga na kanalu. Adresa je tajna: čuvamo je zapečaćenu i posle unosa je ne prikazujemo, samo ime sajta.
          </p>
          {fieldErrors.url && (
            <p id="ical-url-error" className="field-error">
              {fieldErrors.url}
            </p>
          )}
        </div>
        <div className="row">
          <button type="submit" disabled={busy}>
            {feed ? 'Sačuvaj adresu' : 'Dodaj feed'}
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </form>
    </Modal>
  );
}
