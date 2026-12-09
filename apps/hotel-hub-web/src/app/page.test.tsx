import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import HomePage from './page';

describe('hub-web root page', () => {
  it('has a heading and the Back to top button in Serbian', () => {
    render(<HomePage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Hotel' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nazad na vrh', { selector: 'button' })).toBeInTheDocument();
  });
});
