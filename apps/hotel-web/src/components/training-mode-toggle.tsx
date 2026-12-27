'use client';

import { useEffect, useRef, useState } from 'react';
import { api, send } from '@/lib/api';
import { messageFor } from '@/lib/messages';
import { TRAINING_MARK, type TrainingModeView } from '@/lib/types';

/**
 * The owner's switch for training mode (PUT /settings/training-mode, owner only). The page shows it to the owner
 * alone. A failed first read hides it: the rest of the settings page must not turn red because of it.
 */
export function TrainingModeToggle({ locked }: { locked: boolean }) {
  const [state, setState] = useState<TrainingModeView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    let live = true;
    api<TrainingModeView>('/settings/training-mode')
      .then((s) => {
        if (live) setState(s);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  async function toggle() {
    if (inFlight.current || !state) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      setState(await api<TrainingModeView>('/settings/training-mode', send('PUT', { enabled: !state.trainingMode })));
    } catch (err) {
      setError(messageFor(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (!state) return null;
  return (
    <section className="card stack" aria-labelledby="training-title">
      <h2 id="training-title">Test režim (obuka)</h2>
      <p>
        {state.trainingMode
          ? `Uključen. Svaki novi dokument nosi natpis „${TRAINING_MARK}“.`
          : 'Isključen. Dokumenti se izdaju bez oznake obuke.'}
      </p>
      <p className="muted">
        Test režim samo označava dokumente i naplate. Pravila naplate, fiskalizacije i storna ostaju ista. Prvi pravi fiskalni
        račun ga trajno gasi.
      </p>
      {!state.trainingAvailable && <p className="muted">Objekat je već izdao pravi fiskalni račun, pa test režim više nije dostupan.</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div>
        <button
          type="button"
          className="secondary"
          disabled={locked || busy || (!state.trainingMode && !state.trainingAvailable)}
          onClick={() => void toggle()}
        >
          {state.trainingMode ? 'Isključi test režim' : 'Uključi test režim'}
        </button>
      </div>
    </section>
  );
}
