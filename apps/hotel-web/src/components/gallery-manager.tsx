'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, send } from '@/lib/api';
import { galleryMessage } from '@/lib/gallery-messages';
import type { Gallery, GalleryPhoto } from '@/lib/gallery-types';
import type { UnitType } from '@/lib/types';
import { useReadOnly } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { PhotoUpload } from './photo-upload';

function megabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/** The photo as a screen reader names it in a button. */
function photoName(p: GalleryPhoto, i: number): string {
  return p.caption.sr ?? `fotografija ${i + 1}`;
}

/**
 * The gallery of the website: categories, upload, captions, cover and order.
 * Every role sees it; owner and manager change it (@Roles on the routes). A
 * photo without a Serbian caption is a draft and stays off the website, so it
 * carries the mark "Nedostaje opis". The order is changed by dragging a photo
 * onto another, or with the "Gore"/"Dole" buttons from the keyboard.
 */
export function GalleryManager() {
  const role = useRole();
  const readOnly = useReadOnly();
  // Until the role is known the controls stay and the API still refuses what it must.
  const canChange = role === null || SETTINGS_ROLES.has(role);
  const [gallery, setGallery] = useState<Gallery | null>(null);
  const [unitTypes, setUnitTypes] = useState<UnitType[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadCategory, setUploadCategory] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [newCategory, setNewCategory] = useState({ sr: '', en: '' });

  const load = useCallback(async () => {
    try {
      setGallery(await api<Gallery>('/gallery'));
    } catch (err) {
      setError(galleryMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
    api<UnitType[]>('/unit-types')
      .then((list) => setUnitTypes(list.filter((t) => t.active)))
      .catch(() => undefined);
  }, [load]);

  /** One change at a time; the gallery is read again afterwards, also after a refusal. */
  async function run(change: () => Promise<unknown>, done: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    let ok = false;
    try {
      await change();
      setNotice(done);
      ok = true;
    } catch (err) {
      setError(galleryMessage(err));
    } finally {
      await load();
      setBusy(false);
    }
    return ok;
  }

  function move(from: number, to: number) {
    if (!gallery || from === to || to < 0 || to >= gallery.photos.length) return;
    const ids = gallery.photos.map((p) => p.id);
    const [id] = ids.splice(from, 1);
    ids.splice(to, 0, id);
    void run(() => api('/gallery/order', send('PUT', { photoIds: ids })), 'Redosled je sačuvan.');
  }

  async function addCategory(e: FormEvent) {
    e.preventDefault();
    const name = { sr: newCategory.sr.trim(), ...(newCategory.en.trim() ? { en: newCategory.en.trim() } : {}) };
    if (await run(() => api('/gallery/categories', send('POST', { name })), 'Kategorija je dodata.')) {
      setNewCategory({ sr: '', en: '' });
    }
  }

  const off = busy || readOnly;
  const categories = gallery?.categories ?? [];
  const categoryName = (id: string) => categories.find((c) => c.id === id)?.name.sr ?? '';

  return (
    <section aria-label="Galerija" className="stack">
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
      {!gallery && !error && <p className="muted">Učitavanje…</p>}
      {gallery && (
        <>
          <p className="muted">Zauzeto: {megabytes(gallery.usedBytes)}</p>

          <h2>Kategorije</h2>
          {categories.length === 0 ? (
            <p className="muted">Još nema kategorija. Dodajte prvu (na primer Sobe, Restoran ili Okolina), pa fotografije.</p>
          ) : (
            <ul className="list">
              {categories.map((c) => (
                <li key={c.id}>
                  {c.name.sr}
                  {c.name.en && <span className="muted"> / {c.name.en}</span>}
                </li>
              ))}
            </ul>
          )}
          {canChange && (
            <form className="row" onSubmit={(e) => void addCategory(e)}>
              <label>
                Naziv kategorije
                <input value={newCategory.sr} maxLength={200} required onChange={(e) => setNewCategory({ ...newCategory, sr: e.target.value })} />
              </label>
              <label>
                Naziv na engleskom
                <input value={newCategory.en} maxLength={200} onChange={(e) => setNewCategory({ ...newCategory, en: e.target.value })} />
              </label>
              <button type="submit" className="secondary" disabled={off}>
                Dodaj kategoriju
              </button>
            </form>
          )}

          {canChange && categories.length > 0 && (
            <div className="card stack">
              <label>
                Kategorija novih fotografija
                <select value={uploadCategory || categories[0].id} onChange={(e) => setUploadCategory(e.target.value)}>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name.sr}
                    </option>
                  ))}
                </select>
              </label>
              <PhotoUpload categoryId={uploadCategory || categories[0].id} disabled={off} onUploaded={load} />
            </div>
          )}

          <h2>Fotografije ({gallery.photos.length})</h2>
          {gallery.photos.length === 0 && <p className="muted">Još nema fotografija.</p>}
          {canChange && gallery.photos.length > 1 && (
            <p className="muted">Fotografije idu na sajt ovim redom. Prevucite fotografiju na novo mesto ili koristite dugmad „Gore“ i „Dole“.</p>
          )}
          <ol className="list" aria-label="Fotografije">
            {gallery.photos.map((p, i) => {
              const name = photoName(p, i);
              const thumb = p.variants[0];
              return (
                <li
                  key={p.id}
                  data-testid={`photo-${p.id}`}
                  draggable={canChange && !off}
                  onDragStart={(e) => {
                    setDragged(p.id);
                    // Firefox starts a drag only with some data set.
                    e.dataTransfer?.setData('text/plain', p.id);
                  }}
                  onDragOver={(e) => {
                    if (dragged) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragged) move(gallery.photos.findIndex((x) => x.id === dragged), i);
                    setDragged(null);
                  }}
                  onDragEnd={() => setDragged(null)}
                >
                  <div className="head">
                    {thumb && (
                      <img
                        src={`/api/media/${thumb.sha256}`}
                        alt={p.caption.sr ?? 'Fotografija bez opisa'}
                        width={160}
                        height={Math.round((160 * p.height) / p.width)}
                        loading="lazy"
                      />
                    )}
                    <div className="stack">
                      <strong>{p.caption.sr ?? 'Bez opisa'}</strong>
                      <span className="muted">{categoryName(p.categoryId)}</span>
                      <span className="row">
                        {p.isCover && <span className="badge">Naslovna</span>}
                        {!p.caption.sr && <span className="badge sev-high">Nedostaje opis</span>}
                      </span>
                    </div>
                    {canChange && (
                      <div className="row">
                        <button type="button" className="secondary" aria-label={`Gore: ${name}`} disabled={off || i === 0} onClick={() => move(i, i - 1)}>
                          Gore
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`Dole: ${name}`}
                          disabled={off || i === gallery.photos.length - 1}
                          onClick={() => move(i, i + 1)}
                        >
                          Dole
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          aria-label={`Uredi: ${name}`}
                          aria-expanded={editing === p.id}
                          disabled={off}
                          onClick={() => setEditing(editing === p.id ? null : p.id)}
                        >
                          Uredi
                        </button>
                        <button
                          type="button"
                          className="danger"
                          aria-label={`Obriši: ${name}`}
                          disabled={off}
                          onClick={() => {
                            if (window.confirm(`Obrisati fotografiju „${name}“? Ovo se ne može vratiti.`)) {
                              void run(() => api(`/gallery/photos/${p.id}`, send('DELETE')), 'Fotografija je obrisana.');
                            }
                          }}
                        >
                          Obriši
                        </button>
                      </div>
                    )}
                  </div>
                  {editing === p.id && (
                    <PhotoForm
                      photo={p}
                      gallery={gallery}
                      unitTypes={unitTypes}
                      disabled={off}
                      onSave={async (body) => {
                        if (await run(() => api(`/gallery/photos/${p.id}`, send('PUT', body)), 'Fotografija je sačuvana.')) setEditing(null);
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}

function PhotoForm({
  photo,
  gallery,
  unitTypes,
  disabled,
  onSave,
}: {
  photo: GalleryPhoto;
  gallery: Gallery;
  unitTypes: UnitType[];
  disabled: boolean;
  onSave: (body: Record<string, unknown>) => void;
}) {
  const [sr, setSr] = useState(photo.caption.sr ?? '');
  const [en, setEn] = useState(photo.caption.en ?? '');
  const [categoryId, setCategoryId] = useState(photo.categoryId);
  const [unitTypeId, setUnitTypeId] = useState(photo.unitTypeId ?? '');
  const [isCover, setIsCover] = useState(photo.isCover);

  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        onSave({ caption: { sr, en }, categoryId, unitTypeId: unitTypeId || null, unitId: photo.unitId, isCover });
      }}
    >
      <label>
        Opis na srpskom
        <textarea value={sr} maxLength={500} onChange={(e) => setSr(e.target.value)} />
      </label>
      <p className="muted">Bez opisa na srpskom fotografija ne ide na sajt. Opis čitaju i pretraživači i čitači ekrana.</p>
      <label>
        Opis na engleskom
        <textarea value={en} maxLength={500} onChange={(e) => setEn(e.target.value)} />
      </label>
      <div className="row">
        <label>
          Kategorija
          <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {gallery.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name.sr}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tip smeštaja
          <select value={unitTypeId} onChange={(e) => setUnitTypeId(e.target.value)}>
            <option value="">Nije vezana za tip</option>
            {unitTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name.sr}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={isCover} onChange={(e) => setIsCover(e.target.checked)} /> Naslovna fotografija
      </label>
      <div className="row">
        <button type="submit" disabled={disabled}>
          Sačuvaj
        </button>
      </div>
    </form>
  );
}
