'use client';

import { BLOCK_KINDS } from '@hotel/hub-protocol';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { BLOCK_LABELS } from '@/lib/site-messages';
import { newBlock, untranslated, type BlockKind, type SiteBlock } from '@/lib/site-types';

function titleOf(b: SiteBlock): string {
  const t = 'title' in b ? b.title : undefined;
  return t?.sr ?? '';
}

/**
 * The blocks of one page, in order. A block is moved by dragging, with the
 * "Gore"/"Dole" buttons, or with the arrow keys while it has focus; hidden
 * blocks stay in the list but not on the site. Changes stay local until the
 * editor saves the whole list.
 */
export function BlockList({
  blocks,
  lang,
  selectedId,
  disabled,
  newId,
  onSelect,
  onChange,
}: {
  blocks: SiteBlock[];
  lang: string;
  selectedId: string | null;
  disabled: boolean;
  newId: () => string;
  onSelect: (id: string | null) => void;
  onChange: (blocks: SiteBlock[]) => void;
}) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [kind, setKind] = useState<BlockKind>('text');
  const [focusId, setFocusId] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);

  // A moved block keeps the keyboard focus.
  useEffect(() => {
    if (focusId) list.current?.querySelector<HTMLElement>(`[data-block-id="${focusId}"]`)?.focus();
  }, [focusId, blocks]);

  function move(from: number, to: number) {
    if (from === to || from < 0 || to < 0 || to >= blocks.length) return;
    const next = [...blocks];
    const [b] = next.splice(from, 1);
    next.splice(to, 0, b);
    onChange(next);
  }

  function onKey(e: KeyboardEvent, i: number) {
    if (disabled || e.target !== e.currentTarget) return;
    const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : null;
    if (to === null) return;
    e.preventDefault();
    setFocusId(blocks[i].id);
    move(i, to);
  }

  return (
    <section aria-label="Blokovi stranice" className="stack">
      {blocks.length > 1 && !disabled && (
        <p className="muted">Prevucite blok na novo mesto, koristite dugmad „Gore“ i „Dole“ ili strelice gore i dole dok je blok izabran tasterom Tab.</p>
      )}
      <ol className="list" aria-label="Blokovi" ref={list}>
        {blocks.map((b, i) => {
          const name = `${BLOCK_LABELS[b.kind]}${titleOf(b) ? `: ${titleOf(b)}` : ''}`;
          const missing = untranslated(b, lang).length > 0;
          return (
            <li
              key={b.id}
              data-block-id={b.id}
              tabIndex={0}
              aria-label={`${name}, ${i + 1}. od ${blocks.length}${b.hidden ? ', sakriven' : ''}`}
              draggable={!disabled}
              onKeyDown={(e) => onKey(e, i)}
              onDragStart={(e) => {
                setDragged(b.id);
                e.dataTransfer?.setData('text/plain', b.id);
              }}
              onDragOver={(e) => {
                if (dragged) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragged) move(blocks.findIndex((x) => x.id === dragged), i);
                setDragged(null);
              }}
              onDragEnd={() => setDragged(null)}
            >
              <div className="head">
                <span className="stack">
                  <strong>{name}</strong>
                  <span className="row">
                    {b.hidden && <span className="badge">Sakriven</span>}
                    {missing && <span className="badge sev-high">Nije prevedeno</span>}
                  </span>
                </span>
                <span className="row">
                  <button type="button" className="secondary" aria-expanded={selectedId === b.id} onClick={() => onSelect(selectedId === b.id ? null : b.id)}>
                    {disabled ? 'Prikaži' : 'Uredi'}
                  </button>
                  <button type="button" className="secondary" aria-label={`Gore: ${name}`} disabled={disabled || i === 0} onClick={() => move(i, i - 1)}>
                    Gore
                  </button>
                  <button type="button" className="secondary" aria-label={`Dole: ${name}`} disabled={disabled || i === blocks.length - 1} onClick={() => move(i, i + 1)}>
                    Dole
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`${b.hidden ? 'Prikaži na sajtu' : 'Sakrij'}: ${name}`}
                    disabled={disabled}
                    onClick={() => onChange(blocks.map((x) => (x.id === b.id ? { ...x, hidden: !x.hidden } : x)))}
                  >
                    {b.hidden ? 'Prikaži na sajtu' : 'Sakrij'}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    aria-label={`Ukloni: ${name}`}
                    disabled={disabled}
                    onClick={() => onChange(blocks.filter((x) => x.id !== b.id))}
                  >
                    Ukloni
                  </button>
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      {!disabled && (
        <div className="row">
          <label>
            Vrsta bloka
            <select value={kind} onChange={(e) => setKind(e.target.value as BlockKind)}>
              {BLOCK_KINDS.map((k) => (
                <option key={k} value={k}>
                  {BLOCK_LABELS[k]}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const b = newBlock(kind, newId());
              onChange([...blocks, b]);
              onSelect(b.id);
            }}
          >
            Dodaj blok
          </button>
        </div>
      )}
    </section>
  );
}
