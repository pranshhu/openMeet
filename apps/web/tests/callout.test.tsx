import type { ReactElement } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Callout } from '@/components/ui/Callout';
import { Button } from '@/components/ui/Button';
import { axe } from './helpers/axe';

const draw = (ui: ReactElement) => render(<div className="theme-dark">{ui}</div>);
const box = (container: HTMLElement) => container.firstElementChild!.firstElementChild as HTMLElement;

describe('Callout', () => {
  it('info: an icon, the title, the text and its action, on the control fill, with no live role', async () => {
    const { container } = draw(
      <Callout kind="info" title="Still waiting?" actions={<Button kind="secondary">Copy a message for the host</Button>}>
        The host may not have seen your request.
      </Callout>
    );
    expect(container).toHaveTextContent(/^Still waiting\?The host may not have seen your request\.Copy a message for the host$/);
    expect(screen.getByRole('button', { name: 'Copy a message for the host' })).toBeInTheDocument();
    expect(box(container)).toHaveClass('bg-control', 'border-hairline');
    expect(box(container).querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('[role], [aria-live]')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('warn: the amber tint and line', async () => {
    const { container } = draw(<Callout kind="warn" title="Careful">Something to know.</Callout>);
    expect(box(container)).toHaveClass('bg-warn-tint', 'border-warn-line');
    expect(box(container).querySelector('svg')).toHaveClass('text-warn');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('danger: the red tint and line', async () => {
    const { container } = draw(<Callout kind="danger" title="Data at risk">Do not close this tab.</Callout>);
    expect(box(container)).toHaveClass('bg-rec-tint', 'border-rec-line');
    expect(box(container).querySelector('svg')).toHaveClass('text-rec');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('ok: the green tint and line, and a title alone draws no text or action row', async () => {
    const { container } = draw(<Callout kind="ok" title="All set" />);
    expect(box(container)).toHaveClass('bg-ok-tint', 'border-ok-line');
    expect(box(container).querySelector('svg')).toHaveClass('text-ok');
    expect(container).toHaveTextContent(/^All set$/);
    expect(screen.queryByRole('button')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('takes a title that holds a name, and breaks one that has no space in it', () => {
    const name = 'x'.repeat(64);
    draw(<Callout kind="danger" title={<>Remove <bdi>{name}</bdi>?</>} />);
    expect(screen.getByText(name).closest('p')).toHaveClass('wrap-anywhere');
    expect(screen.getByText(name).closest('p')).toHaveTextContent(`Remove ${name}?`);
  });

  it('draws each kind with its own icon', () => {
    const paths = (['info', 'warn', 'danger', 'ok'] as const).map((kind) => {
      const { container, unmount } = draw(<Callout kind={kind} title="T" />);
      const d = container.querySelector('svg path')?.getAttribute('d');
      unmount();
      return d;
    });
    expect(new Set(paths).size).toBe(4);
  });
});
