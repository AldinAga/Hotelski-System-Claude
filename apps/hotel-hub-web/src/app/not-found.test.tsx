import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LANG_HEADER } from '@/lib/lang';

let lang: string | null = null;
vi.mock('next/headers', () => ({ headers: async () => new Headers(lang ? { [LANG_HEADER]: lang } : {}) }));

const { default: NotFound } = await import('./not-found');

describe('the public 404 page', () => {
  it('has a heading and Back to top in the language of the page', async () => {
    lang = 'sr';
    render(await NotFound());
    expect(screen.getByRole('heading', { level: 1, name: 'Stranica nije pronađena.' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toBeInTheDocument();
  });

  it('in English on an English page', async () => {
    lang = 'en';
    render(await NotFound());
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found.' })).toBeInTheDocument();
    expect(screen.getByLabelText('Back to top', { selector: 'button' })).toBeInTheDocument();
  });
});
