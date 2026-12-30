import { useState, type ReactNode } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Field } from '@/components/ui/Field';
import { axe } from './helpers/axe';

function Name({
  error,
  end,
  start,
  hint,
}: {
  error?: ReactNode;
  end?: ReactNode;
  start?: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="theme-dark">
      <Field label="Name" error={error} end={end} start={start} hint={hint}>
        {(control) => <input {...control} />}
      </Field>
    </div>
  );
}

describe('Field', () => {
  it('labels its control and says it is valid, with no error and nothing describing it', async () => {
    const { container } = render(<Name />);
    const input = screen.getByLabelText('Name');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('with an error: an alert after an icon, the control invalid and described by it', async () => {
    const { container } = render(<Name error="That name is taken." />);
    const input = screen.getByLabelText('Name');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/^That name is taken\.$/);
    expect(alert.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(input).toHaveAccessibleDescription('That name is taken.');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('drops the error from the description once it is gone', () => {
    const { rerender } = render(<Name error="That name is taken." />);
    rerender(<Name />);
    const input = screen.getByLabelText('Name');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(input).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('draws the end inside the box, after the control', () => {
    render(<Name end={<button type="button">Show</button>} />);
    const input = screen.getByLabelText('Name');
    const end = screen.getByRole('button', { name: 'Show' });
    expect(input.parentElement).toBe(end.parentElement);
    expect(input.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('marks the box red by the control’s aria-invalid, and draws 16 px text on a coarse pointer', () => {
    render(<Name />);
    const boxed = screen.getByLabelText('Name').parentElement!;
    expect(boxed.className).toMatch(/(^|\s)has-aria-invalid:border-rec(\s|$)/);
    expect(boxed.className).toMatch(/(^|\s)pointer-coarse:text-base\/6(\s|$)/);
  });

  it('gives two fields on one page their own ids', () => {
    render(
      <>
        <Name />
        <Field label="Room">{(control) => <input {...control} />}</Field>
      </>
    );
    expect(screen.getByLabelText('Name').id).not.toBe(screen.getByLabelText('Room').id);
  });

  it('keeps the control the caller drew, with its value', () => {
    function Typed() {
      const [v, setV] = useState('');
      return (
        <Field label="Name">{(control) => <input {...control} value={v} onChange={(e) => setV(e.target.value)} />}</Field>
      );
    }
    render(<Typed />);
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Bo' } });
    expect(screen.getByLabelText('Name')).toHaveValue('Bo');
  });

  it('draws start inside the box before the control', async () => {
    const { container } = render(<Name start={<span>prefix/</span>} />);
    const input = screen.getByLabelText('Name');
    const prefix = screen.getByText('prefix/');
    const box = input.parentElement!;
    expect(prefix.parentElement).toBe(box);
    expect(prefix.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(box).toHaveClass('gap-3', 'overflow-hidden', 'pr-4', 'pl-0');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws hint after the box and puts it in aria-describedby when valid', async () => {
    const { container } = render(
      <Name
        hint={
          <>
            <p>First hint.</p>
            <p>Second hint.</p>
          </>
        }
      />
    );
    const input = screen.getByLabelText('Name');
    const box = input.parentElement!;
    const hint = screen.getByText('First hint.').parentElement!;
    expect(box.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.getAttribute('aria-describedby')).toBe(hint.id);
    expect(input).toHaveAccessibleDescription('First hint. Second hint.');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('draws hint after the error alert and lists both in aria-describedby when invalid', async () => {
    const { container } = render(<Name error="Bad name." hint={<p>Rule line.</p>} />);
    const input = screen.getByLabelText('Name');
    const alert = screen.getByRole('alert');
    const hint = screen.getByText('Rule line.').parentElement!;
    expect(alert.compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(input.getAttribute('aria-describedby')).toBe(`${alert.id} ${hint.id}`);
    expect(input).toHaveAccessibleDescription('Bad name. Rule line.');
    expect(await axe(container)).toHaveNoViolations();
  });
});
