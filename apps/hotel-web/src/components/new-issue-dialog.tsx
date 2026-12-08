'use client';

import { useState, type FormEvent } from 'react';
import { ApiError, api, send } from '@/lib/api';
import { today } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { messageFor } from '@/lib/messages';
import { SEVERITIES, type Severity, type Unit } from '@/lib/types';
import { useReadOnly } from '@/lib/use-read-only';
import { SelectField, TextField } from './form-fields';
import { Modal } from './modal';

interface Props {
  units: Pick<Unit, 'id' | 'name'>[];
  onClose: () => void;
  onCreated: () => Promise<void>;
}

/** Report an issue; with "Van funkcije" the unit is blocked from today until the chosen day. */
export function NewIssueDialog({ units, onClose, onCreated }: Props) {
  const idem = useIdempotencyKey();
  const readOnly = useReadOnly();
  const [unitId, setUnitId] = useState(units[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [severity, setSeverity] = useState<Severity>('normal');
  const [outOfOrder, setOutOfOrder] = useState(false);
  const [until, setUntil] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setError('Upišite naslov kvara.');
      return;
    }
    if (outOfOrder && !until) {
      setError('Izaberite dan do kog je jedinica van funkcije.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(
        '/maintenance/issues',
        send('POST', {
          key: idem.key(),
          unitId,
          title: title.trim(),
          ...(description.trim() ? { description: description.trim() } : {}),
          severity,
          // Only a checked box blocks the unit; an unchecked one never sends the date.
          ...(outOfOrder ? { outOfOrderUntil: until } : {}),
        }),
      );
      idem.renew();
      await onCreated();
    } catch (err) {
      // A refusal made nothing, so the next attempt is a new intent; a lost connection keeps the key (the retry is the same request).
      if (!(err instanceof ApiError) || err.code !== 'network_error') idem.renew();
      setError(messageFor(err));
      setBusy(false);
    }
  }

  return (
    <Modal title="Prijava kvara" onClose={onClose} busy={busy}>
      <form className="stack" onSubmit={(e) => void submit(e)}>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <SelectField id="issue-unit" label="Jedinica" value={unitId} onChange={setUnitId} options={units.map((u) => ({ value: u.id, label: u.name }))} />
        <TextField id="issue-title" label="Naslov" value={title} onChange={setTitle} maxLength={200} required />
        <TextField id="issue-description" label="Opis" value={description} onChange={setDescription} maxLength={2000} />
        <SelectField
          id="issue-severity"
          label="Ozbiljnost"
          value={severity}
          onChange={(v) => setSeverity(v as Severity)}
          options={SEVERITIES.map((s) => ({ value: s.value, label: s.label }))}
        />
        <label className="check">
          <input type="checkbox" checked={outOfOrder} onChange={(e) => setOutOfOrder(e.target.checked)} />
          Van funkcije
        </label>
        {outOfOrder && (
          <div className="field">
            <label htmlFor="issue-until">Van funkcije do</label>
            <input id="issue-until" name="issue-until" type="date" min={today()} value={until} onChange={(e) => setUntil(e.target.value)} aria-describedby="issue-until-help" />
            <p id="issue-until-help" className="help">
              Jedinica se blokira od današnjeg poslovnog dana. Izabrani dan je prvi dan kad je ponovo slobodna.
            </p>
          </div>
        )}
        <div className="row">
          <button type="submit" disabled={busy || readOnly || !unitId}>
            Prijavi kvar
          </button>
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Odustani
          </button>
        </div>
      </form>
    </Modal>
  );
}
