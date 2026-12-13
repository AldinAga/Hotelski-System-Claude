'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, send } from '@/lib/api';
import type { Gallery, GalleryPhoto } from '@/lib/gallery-types';
import { newKey } from '@/lib/idempotency';
import { CONFLICT_MESSAGE, LANGUAGE_LABELS, siteMessage } from '@/lib/site-messages';
import { cleanBlock, EDIT_LANGUAGES, type EditLanguage, type SiteBlock, type SiteSettings, type SiteView } from '@/lib/site-types';
import { useReadOnly } from '@/lib/use-read-only';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';
import { BlockForm } from './block-form';
import { BlockList } from './block-list';
import { DevicePreview } from './device-preview';
import { ThemePicker } from './theme-picker';

function settingsOf(s: SiteView): SiteSettings {
  return { theme: s.theme, colors: s.colors, fonts: s.fonts, logoPhotoId: s.logoPhotoId, languages: s.languages, domain: s.domain };
}

/**
 * The website editor (spec §6.1): look, pages and the blocks of a page, with a
 * preview at three widths. Block changes stay local until "Sačuvaj"; the whole
 * list goes out with the version it was based on, so a change someone made in
 * between is a 409 instead of being overwritten. Look and pages are saved at
 * once. Every role sees the editor; owner and manager change the site.
 */
export function SiteEditor() {
  const role = useRole();
  const readOnly = useReadOnly();
  const canChange = role === null || SETTINGS_ROLES.has(role);
  const [site, setSite] = useState<SiteView | null>(null);
  const [photos, setPhotos] = useState<GalleryPhoto[]>([]);
  const [pageId, setPageId] = useState<string | null>(null);
  /** Unsaved blocks of the open page, and the version they are based on. */
  const [draft, setDraft] = useState<SiteBlock[] | null>(null);
  const [base, setBase] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [lang, setLang] = useState<EditLanguage>('sr');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [newPage, setNewPage] = useState({ slug: '', sr: '', en: '' });

  const load = useCallback(async () => {
    try {
      const s = await api<SiteView>('/site');
      setSite(s);
      setBase(s.version);
      setDraft(null);
      setConflict(false);
      setError(null);
    } catch (err) {
      setError(siteMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
    api<Gallery>('/gallery')
      .then((g) => setPhotos(g.photos))
      .catch(() => undefined);
  }, [load]);

  /**
   * A change other than blocks answers with the site at a new version. Unsaved
   * blocks move to it only when this change was the only one since they were
   * based; otherwise their save stays a conflict.
   */
  function adopt(next: SiteView) {
    if (site && draft && !(base === site.version && next.version === site.version + 1)) {
      setSite(next);
      return;
    }
    setSite(next);
    setBase(next.version);
  }

  async function run(change: () => Promise<SiteView>, done: string): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      adopt(await change());
      setNotice(done);
      return true;
    } catch (err) {
      setError(siteMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!site || !page || !draft || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const next = await api<SiteView>(`/site/pages/${page.id}/blocks`, send('PUT', { version: base, blocks: draft.map(cleanBlock) }));
      setSite(next);
      setBase(next.version);
      setDraft(null);
      setNotice('Izmene su sačuvane. Pregled je osvežen.');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'version_conflict') setConflict(true);
      else setError(siteMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!site) return error ? <p role="alert" className="error">{error}</p> : <p className="muted">Učitavanje…</p>;

  const page = site.pages.find((p) => p.id === pageId) ?? site.pages.find((p) => p.isHome) ?? site.pages[0];
  const blocks = draft ?? page.blocks;
  const block = blocks.find((b) => b.id === selected) ?? null;
  const off = busy || readOnly || !canChange;
  const previewLang = site.languages.includes(lang) ? lang : 'sr';

  function openPage(id: string) {
    if (draft && !window.confirm('Nesačuvane izmene ove stranice biće izgubljene. Nastaviti?')) return;
    setDraft(null);
    setBase(site!.version);
    setSelected(null);
    setPageId(id);
  }

  async function addPage(e: FormEvent) {
    e.preventDefault();
    const title = { sr: newPage.sr.trim(), ...(newPage.en.trim() ? { en: newPage.en.trim() } : {}) };
    if (await run(() => api<SiteView>('/site/pages', send('POST', { slug: newPage.slug.trim(), title })), 'Stranica je dodata.')) {
      setNewPage({ slug: '', sr: '', en: '' });
    }
  }

  return (
    <div className="stack">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {conflict && (
        <div role="alert" className="error stack">
          <p>{CONFLICT_MESSAGE}</p>
          <div className="row">
            <button type="button" onClick={() => void load()}>
              Osveži prikaz
            </button>
          </div>
        </div>
      )}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}

      <ThemePicker
        settings={settingsOf(site)}
        photos={photos}
        disabled={off}
        onChange={(s) => void run(() => api<SiteView>('/site/settings', send('PUT', s)), 'Izgled sajta je sačuvan.')}
      />

      <section aria-label="Stranice" className="stack">
        <h2>Stranice</h2>
        <div className="row">
          <label>
            Stranica
            <select value={page.id} onChange={(e) => openPage(e.target.value)}>
              {site.pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title.sr ?? p.slug} {p.isHome ? '(početna)' : `(/${p.slug})`}
                </option>
              ))}
            </select>
          </label>
          {!page.isHome && canChange && (
            <button
              type="button"
              className="danger"
              disabled={off}
              onClick={() => {
                if (window.confirm(`Obrisati stranicu „${page.title.sr ?? page.slug}“ sa svim blokovima?`)) {
                  void run(() => api<SiteView>(`/site/pages/${page.id}`, send('DELETE')), 'Stranica je obrisana.').then((ok) => {
                    if (!ok) return;
                    // Its unsaved blocks went with it; read the site afresh and open the home page.
                    setPageId(null);
                    setSelected(null);
                    void load();
                  });
                }
              }}
            >
              Obriši stranicu
            </button>
          )}
        </div>
        {canChange && (
          <form className="row" onSubmit={(e) => void addPage(e)}>
            <label>
              Adresa nove stranice
              <input value={newPage.slug} required maxLength={100} pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="restoran" onChange={(e) => setNewPage({ ...newPage, slug: e.target.value })} />
            </label>
            <label>
              Naslov
              <input value={newPage.sr} required maxLength={300} onChange={(e) => setNewPage({ ...newPage, sr: e.target.value })} />
            </label>
            <label>
              Naslov na engleskom
              <input value={newPage.en} maxLength={300} onChange={(e) => setNewPage({ ...newPage, en: e.target.value })} />
            </label>
            <button type="submit" className="secondary" disabled={off}>
              Dodaj stranicu
            </button>
          </form>
        )}
      </section>

      <section aria-label="Sadržaj stranice" className="stack">
        <h2>Sadržaj: {page.title.sr ?? page.slug}</h2>
        <div className="row" role="radiogroup" aria-label="Jezik unosa">
          {EDIT_LANGUAGES.map((l) => (
            <label key={l} className="check">
              <input type="radio" name="site-lang" value={l} checked={lang === l} onChange={() => setLang(l)} /> {LANGUAGE_LABELS[l]}
            </label>
          ))}
        </div>
        {lang !== 'sr' && !site.languages.includes(lang) && (
          <p className="muted">Engleska verzija sajta je isključena u izgledu sajta; prevod se čuva, ali se ne prikazuje.</p>
        )}
        <BlockList
          blocks={blocks}
          lang={lang}
          selectedId={selected}
          disabled={off}
          newId={newKey}
          onSelect={setSelected}
          onChange={(next) => {
            setDraft(next);
            setNotice(null);
          }}
        />
        {block && (
          <BlockForm
            block={block}
            lang={lang}
            photos={photos}
            disabled={off}
            onChange={(b) => setDraft(blocks.map((x) => (x.id === b.id ? b : x)))}
          />
        )}
        {canChange && (
          <div className="row">
            <button type="button" disabled={off || !draft} onClick={() => void save()}>
              Sačuvaj izmene
            </button>
            {draft && <span className="muted">Ima nesačuvanih izmena.</span>}
          </div>
        )}
      </section>

      <DevicePreview lang={previewLang} path={page.slug} revision={site.version} />
    </div>
  );
}
