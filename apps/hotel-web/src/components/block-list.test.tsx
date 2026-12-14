import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { SiteBlock } from '@/lib/site-types';
import { BlockList } from './block-list';

const BLOCKS: SiteBlock[] = [
  { id: 'a', hidden: false, kind: 'hero', title: { sr: 'Prvi' } },
  { id: 'b', hidden: false, kind: 'text', text: { sr: 'Drugi' } },
  { id: 'c', hidden: false, kind: 'faq', title: { sr: 'Treći' }, items: [] },
];

function Harness({ onChange, disabled = false }: { onChange: (b: SiteBlock[]) => void; disabled?: boolean }) {
  const [blocks, setBlocks] = useState(BLOCKS);
  return (
    <BlockList
      blocks={blocks}
      lang="sr"
      selectedId={null}
      disabled={disabled}
      newId={() => 'new'}
      onSelect={() => undefined}
      onChange={(next) => {
        onChange(next);
        setBlocks(next);
      }}
    />
  );
}

const order = () => within(screen.getByRole('list', { name: 'Blokovi' })).getAllByRole('listitem').map((li) => li.dataset.blockId);

describe('BlockList', () => {
  it('moving works from the keyboard: arrows on a focused block, and the block keeps the focus', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const first = screen.getAllByRole('listitem')[0];
    first.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(order()).toEqual(['b', 'a', 'c']);
    expect(document.activeElement).toHaveAttribute('data-block-id', 'a');
    await userEvent.keyboard('{ArrowDown}');
    expect(order()).toEqual(['b', 'c', 'a']);
    await userEvent.keyboard('{ArrowDown}'); // already last: nothing
    await userEvent.keyboard('{ArrowUp}');
    expect(order()).toEqual(['b', 'a', 'c']);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('an arrow pressed inside a button of the block does not move it', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    screen.getByRole('button', { name: 'Gore: Tekst' }).focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('dragging a block onto another moves it there', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const [a, , c] = screen.getAllByRole('listitem');
    fireEvent.dragStart(c);
    fireEvent.dragOver(a);
    fireEvent.drop(a);
    expect(order()).toEqual(['c', 'a', 'b']);
  });

  it('when disabled the arrows do nothing', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} disabled />);
    screen.getAllByRole('listitem')[0].focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(onChange).not.toHaveBeenCalled();
    expect(order()).toEqual(['a', 'b', 'c']);
  });
});
