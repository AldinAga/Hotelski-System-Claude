'use client';

import { useEffect, useState } from 'react';
import type { LicenceSnapshot } from '@/components/licence-banner';
import { api } from './api';

/**
 * The modules the licence includes, from GET /licence. Menu entries of a
 * module that is not licensed stay hidden: until the answer arrives, and
 * when it fails (`ready` is true after either, so a screen can tell
 * "not licensed" from "not known yet").
 */
export function useModules(): { has(key: string): boolean; ready: boolean } {
  const [modules, setModules] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    api<LicenceSnapshot>('/licence')
      .then((l) => {
        if (live) setModules(l.modules);
      })
      .catch(() => {
        if (live) setModules([]);
      });
    return () => {
      live = false;
    };
  }, []);
  return { ready: modules !== null, has: (key) => modules?.includes(key) ?? false };
}
