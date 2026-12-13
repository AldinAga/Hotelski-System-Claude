'use client';

import type { GalleryPhoto } from '@/lib/gallery-types';
import { BLOCK_LABELS, fieldLabel, LANGUAGE_LABELS } from '@/lib/site-messages';
import { untranslated, type Localized, type SiteBlock } from '@/lib/site-types';

type Obj = Record<string, unknown>;
type Item = Record<string, unknown>;

const TEXT_FIELDS: Partial<Record<SiteBlock['kind'], Array<[string, string, boolean]>>> = {
  hero: [['title', 'Naslov', false], ['subtitle', 'Podnaslov', false]],
  story: [['title', 'Naslov', false], ['text', 'Tekst', true]],
  rooms: [['title', 'Naslov', false], ['intro', 'Uvod', true]],
  gallery: [['title', 'Naslov', false]],
  restaurant: [['title', 'Naslov', false], ['text', 'Tekst', true]],
  offers: [['title', 'Naslov', false]],
  testimonials: [['title', 'Naslov', false]],
  location: [['title', 'Naslov', false], ['text', 'Tekst', true]],
  faq: [['title', 'Naslov', false]],
  text: [['title', 'Naslov', false], ['text', 'Tekst', true]],
};

const ITEM_FIELDS: Partial<Record<SiteBlock['kind'], Array<[string, string, boolean]>>> = {
  offers: [['title', 'Naslov ponude', false], ['text', 'Opis ponude', true]],
  testimonials: [['quote', 'Utisak', true]],
  faq: [['question', 'Pitanje', false], ['answer', 'Odgovor', true]],
};

const NOTES: Partial<Record<SiteBlock['kind'], string>> = {
  rooms: 'Sobe, njihove opise i fotografije sajt uzima iz tipova smeštaja i galerije.',
  location: 'Adresu i kontakt sajt uzima iz podataka o firmi.',
};

function photoName(p: GalleryPhoto, i: number): string {
  return p.caption.sr ?? `Fotografija ${i + 1} (bez opisa, ne ide na sajt)`;
}

/** One block's fields in the language being written; the Serbian text is shown beside the English field. */
export function BlockForm({
  block,
  lang,
  photos,
  disabled,
  onChange,
}: {
  block: SiteBlock;
  lang: string;
  photos: GalleryPhoto[];
  disabled: boolean;
  onChange: (block: SiteBlock) => void;
}) {
  const o = block as unknown as Obj;
  const update = (patch: Obj) => onChange({ ...o, ...patch } as unknown as SiteBlock);
  const missing = untranslated(block, lang);

  function textField(holder: Obj, key: string, label: string, multiline: boolean, set: (t: Localized) => void, id: string) {
    const value = (holder[key] as Localized | undefined) ?? {};
    const props = {
      id,
      value: value[lang] ?? '',
      disabled,
      onChange: (e: { target: { value: string } }) => set({ ...value, [lang]: e.target.value }),
    };
    return (
      <label key={id} htmlFor={id}>
        {label} ({LANGUAGE_LABELS[lang] ?? lang})
        {multiline ? <textarea {...props} rows={4} /> : <input {...props} />}
        {lang !== 'sr' && value.sr && <span className="muted">Srpski: {value.sr}</span>}
      </label>
    );
  }

  function photoSelect(holder: Obj, label: string, set: (photo: string | undefined) => void, id: string) {
    return (
      <label key={id} htmlFor={id}>
        {label}
        <select id={id} value={(holder.photo as string | undefined) ?? ''} disabled={disabled} onChange={(e) => set(e.target.value || undefined)}>
          <option value="">Bez fotografije</option>
          {photos.map((p, i) => (
            <option key={p.id} value={p.id}>
              {photoName(p, i)}
            </option>
          ))}
        </select>
      </label>
    );
  }

  const items = (o.items as Item[] | undefined) ?? [];
  const setItem = (i: number, patch: Item) => update({ items: items.map((x, j) => (j === i ? { ...x, ...patch } : x)) });

  return (
    <section aria-label={`Uređivanje: ${BLOCK_LABELS[block.kind]}`} className="card stack">
      <h3>{BLOCK_LABELS[block.kind]}</h3>
      {missing.length > 0 && (
        <p role="note" className="error">
          Nije prevedeno na {LANGUAGE_LABELS[lang]?.toLowerCase() ?? lang}: {missing.map(fieldLabel).join(', ')}. Dok nema prevoda, sajt na tom jeziku
          prikazuje srpski tekst.
        </p>
      )}
      {NOTES[block.kind] && <p className="muted">{NOTES[block.kind]}</p>}
      {(TEXT_FIELDS[block.kind] ?? []).map(([key, label, multiline]) =>
        textField(o, key, label, multiline, (t) => update({ [key]: t }), `block-${block.id}-${key}`),
      )}
      {['hero', 'story', 'restaurant'].includes(block.kind)
        ? photoSelect(o, 'Fotografija', (photo) => update({ photo }), `block-${block.id}-photo`)
        : null}
      {block.kind === 'gallery' && (
        <fieldset disabled={disabled}>
          <legend>Fotografije u bloku</legend>
          {photos.length === 0 && <p className="muted">Galerija je prazna.</p>}
          {photos.map((p, i) => (
            <label key={p.id} className="check">
              <input
                type="checkbox"
                checked={block.photos.includes(p.id)}
                onChange={(e) => update({ photos: e.target.checked ? [...block.photos, p.id] : block.photos.filter((x) => x !== p.id) })}
              />{' '}
              {photoName(p, i)}
            </label>
          ))}
        </fieldset>
      )}
      {ITEM_FIELDS[block.kind] && (
        <div className="stack">
          {items.map((item, i) => (
            <fieldset key={i} disabled={disabled} className="stack">
              <legend>Stavka {i + 1}</legend>
              {ITEM_FIELDS[block.kind]!.map(([key, label, multiline]) =>
                textField(item, key, label, multiline, (t) => setItem(i, { [key]: t }), `block-${block.id}-${i}-${key}`),
              )}
              {block.kind === 'testimonials' && (
                <label htmlFor={`block-${block.id}-${i}-author`}>
                  Ime gosta
                  <input id={`block-${block.id}-${i}-author`} value={(item.author as string) ?? ''} maxLength={200} onChange={(e) => setItem(i, { author: e.target.value })} />
                </label>
              )}
              {block.kind === 'offers' && photoSelect(item, 'Fotografija ponude', (photo) => setItem(i, { photo }), `block-${block.id}-${i}-photo`)}
              <div className="row">
                <button type="button" className="danger" onClick={() => update({ items: items.filter((_, j) => j !== i) })}>
                  Ukloni stavku {i + 1}
                </button>
              </div>
            </fieldset>
          ))}
          {!disabled && (
            <div className="row">
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  update({
                    items: [
                      ...items,
                      block.kind === 'offers' ? { title: {}, text: {} } : block.kind === 'faq' ? { question: {}, answer: {} } : { quote: {}, author: '' },
                    ],
                  })
                }
              >
                Dodaj stavku
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
