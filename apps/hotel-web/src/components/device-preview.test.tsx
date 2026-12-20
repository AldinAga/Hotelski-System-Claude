import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DevicePreview } from './device-preview';

describe('DevicePreview', () => {
  it('has three widths, 1280, 820 and 390 px, set on the iframe and never in its address', async () => {
    render(<DevicePreview lang="en" path="sobe" revision={1} />);
    const frame = () => screen.getByTitle('Pregled sajta');
    const src = '/sajt/pregled?lang=en&path=sobe';
    expect(frame()).toHaveAttribute('width', '1280');
    expect(screen.getByRole('button', { name: 'Računar (1280 px)' })).toHaveAttribute('aria-pressed', 'true');
    for (const [name, width] of [['Tablet (820 px)', '820'], ['Telefon (390 px)', '390'], ['Računar (1280 px)', '1280']]) {
      await userEvent.click(screen.getByRole('button', { name }));
      expect(frame()).toHaveAttribute('width', width);
      expect(frame()).toHaveAttribute('src', src);
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    }
    expect(screen.getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
  });

  it('a new revision loads the preview again; the same revision keeps it', () => {
    const { rerender } = render(<DevicePreview lang="sr" path="" revision={1} />);
    const first = screen.getByTitle('Pregled sajta');
    rerender(<DevicePreview lang="sr" path="" revision={1} />);
    expect(screen.getByTitle('Pregled sajta')).toBe(first);
    rerender(<DevicePreview lang="sr" path="" revision={2} />);
    expect(screen.getByTitle('Pregled sajta')).not.toBe(first);
  });
});
