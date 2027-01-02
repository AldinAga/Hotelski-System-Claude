import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch } from '@/test/fetch-mock';
import EturistaLayout from './layout';
import EturistaPage from './page';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('/eturista layout', () => {
  // Mutation: render the page without AppShell in layout.tsx -> no menu, no e-Turista entry, no back-to-top button.
  it('has the menu with the e-Turista entry and the back-to-top button, and the page has its heading', async () => {
    mockFetch({
      'GET /api/licence': { body: { activated: true, modules: ['hotel.core', 'hotel.eturista'], limits: {}, state: 'VALID' } },
      'GET /api/auth/me': { body: { role: 'receptionist' } },
      'GET /api/eturista/queue': { body: [] },
    });
    const { container } = render(
      <EturistaLayout>
        <EturistaPage />
      </EturistaLayout>,
    );
    await screen.findByText('Nema gostiju na listi (prijave).');
    const menu = screen.getByRole('navigation', { name: 'Glavni meni' });
    expect(await screen.findByRole('link', { name: 'e-Turista' })).toHaveAttribute('href', '/eturista');
    expect(menu.querySelector('a[href="/eturista"]')).not.toBeNull();
    // aria-hidden until the page is scrolled, so it is found by its label, not by role.
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toHaveClass('back-to-top', 'back-to-top--app');
    expect(container.querySelector('main h1')).toHaveTextContent('e-Turista');
  });
});
