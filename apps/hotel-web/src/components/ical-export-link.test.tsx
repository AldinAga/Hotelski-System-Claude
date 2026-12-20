import { render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IcalExportLink } from './ical-export-link';

const LINK = 'https://hub.example.com/api/hub/v1/ical/TOKENabc123.ics';

afterEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('IcalExportLink', () => {
  it('shows the link with the warning that it cannot be shown again', () => {
    render(<IcalExportLink title="Link za izvoz: Soba 1" url={LINK} onClose={() => undefined} />);
    const dialog = screen.getByRole('dialog', { name: 'Link za izvoz: Soba 1' });
    expect(within(dialog).getByLabelText('Link kalendara')).toHaveValue(LINK);
    expect(dialog).toHaveTextContent('Sačuvajte link sada; posle zatvaranja ga ne možemo ponovo prikazati.');
    expect(dialog).toHaveTextContent('Posle rotacije stari link prestaje da radi čim hub primi promenu (odmah dok je instalacija povezana sa hubom).');
  });

  it('the field is read-only and "Kopiraj" is there', () => {
    render(<IcalExportLink title="Link" url={LINK} onClose={() => undefined} />);
    expect(screen.getByLabelText('Link kalendara')).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Kopiraj' })).toBeInTheDocument();
  });

  it('Escape keeps the dialog until "Kopiraj" is pressed; "Zatvori" always closes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<IcalExportLink title="Link" url={LINK} onClose={onClose} />);
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Kopiraj' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Zatvori' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('writes the link to the clipboard on "Kopiraj" and to no storage', async () => {
    // setup() gives the page user-event's own clipboard; the spy watches what the dialog writes to it.
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    render(<IcalExportLink title="Link" url={LINK} onClose={() => undefined} />);
    await user.click(screen.getByRole('button', { name: 'Kopiraj' }));
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(await screen.findByRole('status')).toHaveTextContent('Link je kopiran.');
    expect(setItem).not.toHaveBeenCalled();
  });

  it('after "Zatvori" the owner of the dialog drops it and nothing on the page shows the link', async () => {
    // A parent as in IcalFeeds: the link lives in its state only while the dialog is open.
    function Parent() {
      const [url, setUrl] = useState<string | null>(LINK);
      return url ? <IcalExportLink title="Link" url={url} onClose={() => setUrl(null)} /> : <p>Lista</p>;
    }
    const user = userEvent.setup();
    render(<Parent />);
    expect(screen.getByDisplayValue(LINK)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Zatvori' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByDisplayValue(LINK)).toBeNull();
    expect(document.body.textContent).not.toContain('TOKENabc123');
    for (const store of [window.localStorage, window.sessionStorage]) expect(store.length).toBe(0);
  });
});
