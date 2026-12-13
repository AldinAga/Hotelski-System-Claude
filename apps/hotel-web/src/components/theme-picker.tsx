'use client';

import { SITE_THEMES } from '@hotel/hub-protocol';
import type { GalleryPhoto } from '@/lib/gallery-types';
import { THEME_LABELS } from '@/lib/site-messages';
import type { SiteSettings } from '@/lib/site-types';

/**
 * The look of the site: theme, the two brand colours, the logo and whether the
 * site has an English version. Every change is saved at once (PUT /site/settings
 * takes the whole settings). Fonts and domain are sent back unchanged.
 */
export function ThemePicker({
  settings,
  photos,
  disabled,
  onChange,
}: {
  settings: SiteSettings;
  photos: GalleryPhoto[];
  disabled: boolean;
  onChange: (next: SiteSettings) => void;
}) {
  const logo = settings.logoPhotoId ? photos.find((p) => p.id === settings.logoPhotoId) : undefined;
  const set = (patch: Partial<SiteSettings>) => onChange({ ...settings, ...patch });
  return (
    <section aria-label="Izgled sajta" className="stack">
      <fieldset disabled={disabled}>
        <legend>Tema</legend>
        {SITE_THEMES.map((t) => (
          <label key={t} className="check">
            <input type="radio" name="site-theme" value={t} checked={settings.theme === t} onChange={() => set({ theme: t })} />{' '}
            <strong>{THEME_LABELS[t].name}</strong> <span className="muted">{THEME_LABELS[t].note}</span>
          </label>
        ))}
      </fieldset>
      <div className="row">
        {(['primary', 'accent'] as const).map((k) => (
          <label key={k}>
            {k === 'primary' ? 'Osnovna boja' : 'Boja dugmadi'}
            {/* Saved when the picker closes, not on every step of a drag. */}
            <input
              key={settings.colors[k]}
              type="color"
              defaultValue={settings.colors[k]}
              disabled={disabled}
              onBlur={(e) => e.target.value !== settings.colors[k] && set({ colors: { ...settings.colors, [k]: e.target.value } })}
            />
          </label>
        ))}
        <label>
          Logo
          <select value={settings.logoPhotoId ?? ''} disabled={disabled} onChange={(e) => set({ logoPhotoId: e.target.value || null })}>
            <option value="">Bez logoa (ime objekta)</option>
            {photos.map((p, i) => (
              <option key={p.id} value={p.id}>
                {p.caption.sr ?? `Fotografija ${i + 1} (bez opisa, ne ide na sajt)`}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.languages.includes('en')}
            disabled={disabled}
            onChange={(e) => set({ languages: e.target.checked ? ['sr', 'en'] : ['sr'] })}
          />{' '}
          Sajt i na engleskom
        </label>
      </div>
      {logo && !logo.caption.sr && (
        <p role="alert" className="error">
          Logo nema opis na srpskom, pa neće biti objavljen. Dodajte opis u galeriji.
        </p>
      )}
    </section>
  );
}
