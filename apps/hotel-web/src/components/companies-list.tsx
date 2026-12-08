'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { messageFor } from '@/lib/messages';
import type { Company } from '@/lib/types';
import { useModules } from '@/lib/use-modules';
import { SETTINGS_ROLES, useRole } from '@/lib/use-role';

/** GET /companies returns inactive companies too; they are marked, not hidden. */
export function CompaniesList() {
  const modules = useModules();
  const role = useRole();
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<Company[]>('/companies')
      .then((c) => {
        if (live) setCompanies(c);
      })
      .catch((err: unknown) => {
        if (live) setError(messageFor(err));
      });
    return () => {
      live = false;
    };
  }, []);

  const canManage = role === null || SETTINGS_ROLES.has(role);

  return (
    <main>
      <h1 tabIndex={-1}>Firme</h1>
      {modules.ready && !modules.has('hotel.b2b') && <p className="help">Licenca ne uključuje modul za firme (hotel.b2b).</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!companies && !error && <p className="muted">Učitavanje…</p>}
      {canManage && (
        <p>
          <a href="/firme/nova">Nova firma</a>
        </p>
      )}
      {companies && companies.length === 0 && <p className="muted">Još nema firmi.</p>}
      {companies && companies.length > 0 && (
        <ul className="list">
          {companies.map((c) => (
            <li key={c.id}>
              <div className="head">
                <a href={`/firme/${c.id}`}>{c.name}</a>
                {!c.active && <span className="badge">Neaktivna</span>}
              </div>
              <div className="muted">
                {[c.pib ? `PIB ${c.pib}` : null, c.city, c.country !== 'RS' ? c.country : null, `Rok plaćanja ${c.paymentTermsDays} dana`, c.sefEnabled ? 'SEF uključen' : null]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
