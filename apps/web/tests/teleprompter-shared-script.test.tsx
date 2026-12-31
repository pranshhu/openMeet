import type { ComponentProps } from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { MAX_SCRIPT_LENGTH } from '@openmeet/protocol';
import { PrompterEditor, PrompterStage, readingMinutes, usePrompter } from '@/components/Teleprompter';

beforeEach(() => localStorage.clear());

const editor = () => screen.getByPlaceholderText(/paste your script/i);
const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
const offer = () => screen.getByRole('group', { name: 'Script from the host' });
/** The editor and the text on the stage, joined as the call joins them. */
function Page({ slug, ...rest }: { slug: string } & Omit<ComponentProps<typeof PrompterEditor>, 'prompter'>) {
  const prompter = usePrompter(slug);
  return (
    <>
      <PrompterEditor prompter={prompter} {...rest} />
      {prompter.reading && <PrompterStage prompter={prompter} bottom={false} onClose={() => prompter.setReading(false)} />}
    </>
  );
}
const read = () => screen.getByRole('button', { name: 'Read on stage' });
const send = () => screen.getByRole('button', { name: 'Send to guests' });

describe('readingMinutes', () => {
  it('counts whole minutes at 150 words a minute, and none for no words', () => {
    expect(readingMinutes('')).toBe(0);
    expect(readingMinutes('  \n ')).toBe(0);
    expect(readingMinutes('hello')).toBe(1);
    expect(readingMinutes(words(150))).toBe(1);
    expect(readingMinutes(words(151))).toBe(2);
    expect(readingMinutes(`${words(300)}\n\n${words(150)}`)).toBe(3);
  });
});

describe('PrompterEditor: reading time', () => {
  it('says under the editor how long the script takes to read, and nothing for an empty one', () => {
    render(<Page slug="minutes" />);
    expect(screen.queryByText(/min to read/)).toBeNull();
    fireEvent.change(editor(), { target: { value: words(301) } });
    expect(screen.getByText('About 3 min to read. Your script stays in this browser.')).toBeInTheDocument();
  });
});

describe('PrompterEditor: sending the script', () => {
  const off = () => send().getAttribute('aria-disabled') === 'true';

  it('has no Send for someone who is not given one', () => {
    render(<Page slug="guest" />);
    fireEvent.change(editor(), { target: { value: 'My notes' } });
    expect(screen.queryByRole('button', { name: 'Send to guests' })).toBeNull();
    expect(screen.queryByText(/a copy/)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('sends the text as it stands and says it went, until the text is edited', () => {
    const onSend = vi.fn(() => true);
    render(<Page slug="send-ok" send={{ to: ['Sam'], onSend }} />);
    expect(off()).toBe(true);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    fireEvent.change(editor(), { target: { value: 'Welcome to the show' } });
    expect(editor()).toHaveAccessibleDescription('About 1 min to read. Your script stays in this browser until you send it.');
    fireEvent.click(send());
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('Welcome to the show');
    expect(screen.getByRole('status')).toHaveTextContent('Sent. The others can use it or ignore it.');

    fireEvent.change(editor(), { target: { value: 'Welcome to the show!' } });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('says so when the script did not go out', () => {
    render(<Page slug="send-fail" send={{ to: ['Sam'], onSend: () => false }} />);
    fireEvent.change(editor(), { target: { value: 'Welcome to the show' } });
    fireEvent.click(send());
    expect(screen.getByRole('status')).toHaveTextContent('Not sent: no connection. Try again in a moment.');
  });

  it('will not send a script longer than the bound, and says why', () => {
    const onSend = vi.fn(() => true);
    render(<Page slug="send-long" send={{ to: ['Sam'], onSend }} />);

    fireEvent.change(editor(), { target: { value: 'a'.repeat(MAX_SCRIPT_LENGTH) } });
    expect(off()).toBe(false);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    fireEvent.change(editor(), { target: { value: 'a'.repeat(MAX_SCRIPT_LENGTH + 1) } });
    expect(off()).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('Too long to send: 50,000 characters at most.');
    fireEvent.click(send());
    expect(onSend).not.toHaveBeenCalled();
  });

  it('will not send a script that is only spaces and line breaks', () => {
    const onSend = vi.fn(() => true);
    render(<Page slug="send-blank" send={{ to: ['Sam'], onSend }} />);
    fireEvent.change(editor(), { target: { value: ' \n\t ' } });
    expect(off()).toBe(true);
    fireEvent.click(send());
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it.each([
    [[], 'Nobody else is here yet.'],
    [['Sam'], 'Sam gets a copy. They can use it or ignore it.'],
    [['Sam', 'Ana'], 'Sam and Ana get a copy. They can use it or ignore it.'],
    [['Sam', 'Ana', 'Lee'], 'Sam, Ana and Lee get a copy. They can use it or ignore it.'],
    [['Sam', 'Ana', 'Lee', 'Pat'], 'Everyone here gets a copy. They can use it or ignore it.'],
  ])('says who gets a copy: %j', (to, line) => {
    localStorage.setItem('om_prompter_who', 'Hello');
    render(<Page slug="who" send={{ to, onSend: () => true }} />);
    expect(screen.getByText(line)).toBeInTheDocument();
    expect(off()).toBe(to.length === 0);
  });
});

describe('PrompterEditor: a script from the host', () => {
  it('shows no offer when none is waiting', () => {
    render(<Page slug="none" />);
    expect(screen.queryByRole('group')).toBeNull();
  });

  it('leaves the person’s own script alone until they press Use it, then shows and keeps the host’s', () => {
    localStorage.setItem('om_prompter_take', 'My own notes');
    const onIncomingDone = vi.fn();
    render(<Page slug="take" incoming="Welcome to the show" onIncomingDone={onIncomingDone} />);

    expect(editor()).toHaveValue('My own notes');
    expect(offer()).toHaveTextContent('The host sent a script, about 1 min to read. Using it replaces yours.');
    expect(offer().compareDocumentPosition(editor()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(localStorage.getItem('om_prompter_take')).toBe('My own notes');
    expect(onIncomingDone).not.toHaveBeenCalled();

    fireEvent.click(within(offer()).getByRole('button', { name: 'Use it' }));
    expect(editor()).toHaveValue('Welcome to the show');
    expect(localStorage.getItem('om_prompter_take')).toBe('Welcome to the show');
    expect(onIncomingDone).toHaveBeenCalledTimes(1);
  });

  it('does not touch what is being typed when a script arrives', () => {
    const { rerender } = render(<Page slug="typing" />);
    fireEvent.change(editor(), { target: { value: 'Half a sentence' } });
    act(() => editor().focus());
    rerender(<Page slug="typing" incoming="Welcome to the show" hostName="Maya" />);
    expect(editor()).toHaveValue('Half a sentence');
    expect(editor()).toHaveFocus();
    expect(screen.getByRole('group', { name: 'Script from Maya' })).toHaveTextContent('Maya sent a script');
  });

  it('says nothing about replacing when the person has no script of their own', () => {
    render(<Page slug="empty" incoming="Welcome to the show" />);
    expect(offer()).toHaveTextContent('The host sent a script, about 1 min to read.');
    expect(offer()).not.toHaveTextContent('replaces yours');
  });

  it('keeps the person’s own script on Ignore, and reports the answer', () => {
    localStorage.setItem('om_prompter_ignore', 'My own notes');
    const onIncomingDone = vi.fn();
    render(<Page slug="ignore" incoming="Welcome to the show" onIncomingDone={onIncomingDone} />);
    fireEvent.click(within(offer()).getByRole('button', { name: 'Ignore' }));
    expect(onIncomingDone).toHaveBeenCalledTimes(1);
    expect(editor()).toHaveValue('My own notes');
    expect(localStorage.getItem('om_prompter_ignore')).toBe('My own notes');
  });

  it.each(['Use it', 'Ignore'])('gives the focus to Read on stage when %s goes with the offer', (name) => {
    render(<Page slug="focus" incoming="Welcome to the show" />);
    const answer = within(offer()).getByRole('button', { name });
    act(() => answer.focus());
    fireEvent.click(answer);
    expect(read()).toHaveFocus();
  });

  it('names the reading time of what was sent, not of the person’s own script', () => {
    render(<Page slug="long" incoming={words(451)} />);
    expect(offer()).toHaveTextContent('about 4 min to read');
  });

  it('takes a script that is running off the stage on Use it, and the next one starts at its first line', () => {
    localStorage.setItem('om_prompter_scroll', 'line\n'.repeat(200));
    const { rerender } = render(<Page slug="scroll" />);
    fireEvent.click(read());
    screen.getByTestId('prompter-text').scrollTop = 400;

    // Ignore leaves it where it is.
    rerender(<Page slug="scroll" incoming="Welcome to the show" />);
    fireEvent.click(within(offer()).getByRole('button', { name: 'Ignore' }));
    expect(screen.getByTestId('prompter-text').scrollTop).toBe(400);
    fireEvent.click(within(offer()).getByRole('button', { name: 'Use it' }));
    expect(screen.queryByRole('region', { name: 'Teleprompter' })).toBeNull();
    fireEvent.click(read());
    expect(screen.getByTestId('prompter-text')).toHaveTextContent('Welcome to the show');
    expect(screen.getByTestId('prompter-text').scrollTop).toBe(0);
  });
});
