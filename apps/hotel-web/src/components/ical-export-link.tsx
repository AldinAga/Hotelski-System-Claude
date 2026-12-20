'use client';

import { useState } from 'react';
import { EXPORT_LINK_WARNING } from '@/lib/ical-messages';
import { TextField } from './form-fields';
import { Modal } from './modal';

/**
 * The export link of a feed, shown once: the API keeps only a hash of its token. The URL lives in this
 * dialog's props only; closing drops it. Until it is copied only "Zatvori" closes it (a stray Escape would lose it).
 */
export function IcalExportLink({ title, url, onClose }: { title: string; url: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [pressed, setPressed] = useState(false);

  async function copy() {
    setPressed(true);
    try {
      await navigator.clipboard.writeText(url);
      setCopied('yes');
    } catch {
      // No clipboard (plain HTTP on the LAN, or refused): select the field so Ctrl+C works.
      document.querySelector<HTMLInputElement>('#ical-export-url')?.select();
      setCopied('no');
    }
  }

  return (
    <Modal title={title} onClose={onClose} busy={!pressed}>
      <div className="stack">
        <p className="warn">{EXPORT_LINK_WARNING}</p>
        <TextField id="ical-export-url" label="Link kalendara" value={url} onChange={() => undefined} readOnly selectOnFocus autoComplete="off" />
        <div className="row">
          <button type="button" onClick={() => void copy()}>
            Kopiraj
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Zatvori
          </button>
        </div>
        {copied === 'yes' && (
          <p role="status" className="notice">
            Link je kopiran.
          </p>
        )}
        {copied === 'no' && (
          <p role="status" className="muted">
            Kopiranje nije uspelo. Link je izabran; kopirajte ga prečicom Ctrl+C.
          </p>
        )}
      </div>
    </Modal>
  );
}
