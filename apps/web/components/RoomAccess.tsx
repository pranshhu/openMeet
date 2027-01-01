'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { MAX_PASSCODE_LENGTH, MIN_PASSCODE_LENGTH } from '@openmeet/protocol';
import { isComposing } from '@/lib/ime';
import type { RoomAccess as Access } from '@/lib/room-access';
import { Button } from './ui/Button';
import { Callout } from './ui/Callout';
import { Disclosure } from './ui/Disclosure';
import { Field } from './ui/Field';
import { Switch } from './ui/Switch';

export type AccessChange = { locked?: boolean; waitingRoom?: boolean; passcode?: string | null };
export type JoinRule = 'anyone' | 'ask' | 'nobody';

const RULES: { rule: JoinRule; label: string; change: AccessChange }[] = [
  { rule: 'anyone', label: 'Anyone with the link', change: { locked: false, waitingRoom: false } },
  { rule: 'ask', label: 'Ask me first', change: { locked: false, waitingRoom: true } },
  { rule: 'nobody', label: 'Nobody new', change: { locked: true } },
];

export function joinRule(access: Access): JoinRule {
  return access.locked ? 'nobody' : access.waitingRoom ? 'ask' : 'anyone';
}

/**
 * The host's one row for who may join: a list of three choices and, under Advanced, the passcode. The mark
 * follows what the Room last said: a press sends one message and changes nothing here, so a choice the Room
 * did not get never shows as set.
 */
export function RoomAccess({
  access,
  onChange,
  title,
}: {
  access: Access;
  onChange: (change: AccessChange) => void;
  title?: string | undefined;
}): ReactNode {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const question = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const rule = joinRule(access);
  const someoneWaits = access.waiting.length > 0;
  if (asking && !someoneWaits) setAsking(false);

  const marked = () => list.current?.querySelector<HTMLInputElement>('input:checked');
  // A press moves the browser's focus but not the mark; when the Room moves the mark, the focus goes to it.
  useEffect(() => {
    if (list.current?.contains(document.activeElement)) marked()?.focus({ preventScroll: true });
  }, [rule]);

  function choose(next: JoinRule, change: AccessChange) {
    // The Room lets in everyone at the door when the waiting room goes off, and an arrow key alone chooses.
    const ask = next === 'anyone' && someoneWaits;
    // Drawn now, so Cancel is in the page to take the focus.
    flushSync(() => setAsking(ask));
    if (ask) question.current?.querySelector<HTMLButtonElement>('button:last-child')?.focus();
    else onChange(change);
  }

  function answer(letIn: boolean) {
    marked()?.focus();
    setAsking(false);
    if (letIn) onChange(RULES[0]!.change);
  }

  const hints: Record<JoinRule, string> = {
    anyone: `${access.passcode ? 'Joins after typing the passcode.' : 'Joins straight away.'}${someoneWaits ? ' Everyone waiting comes in now.' : ''}`,
    ask: 'Guests wait until you let them in.',
    nobody: 'The room is locked. People already here can reconnect.',
  };

  return (
    // At 200 percent text one word can be wider than the row.
    <div className="w-full wrap-anywhere">
      <Disclosure title={title ?? 'Room access'} summary={RULES.find((r) => r.rule === rule)!.label}>
        <div className="flex flex-col gap-1.5 text-left">
          {!title && <p className="text-sm/5 font-semibold text-fg">Who can join</p>}
          <div ref={list} role="radiogroup" aria-label="Who can join">
            {RULES.map((r) => (
              <label key={r.rule} className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
                <input
                  type="radio"
                  name={id}
                  className="ds-radio"
                  checked={r.rule === rule}
                  aria-labelledby={`${id}-${r.rule}`}
                  aria-describedby={`${id}-${r.rule}-hint`}
                  onChange={() => choose(r.rule, r.change)}
                />
                <span className="flex min-w-0 flex-col gap-1">
                  <span id={`${id}-${r.rule}`} className="text-base/6 text-fg">
                    {r.label}
                  </span>
                  <span id={`${id}-${r.rule}-hint`} className="text-sm/5 text-fg-2">
                    {hints[r.rule]}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </div>
        {asking && (
          <HandsBackFocus to={marked}>
            {/* At large text the box gives its frame and icon up, so that its buttons stay whole. */}
            <div
              ref={question}
              role="group"
              aria-label="Let everyone in?"
              className="w-full wrap-normal @max-[12rem]:[&_svg]:hidden @max-[12rem]:[&>div]:border-0 @max-[12rem]:[&>div]:bg-transparent @max-[12rem]:[&>div]:p-0"
            >
              <Callout
                kind="info"
                title="Let everyone in?"
                actions={
                  <>
                    <Button onClick={() => answer(true)}>Let in</Button>
                    <Button kind="secondary" onClick={() => answer(false)}>
                      Cancel
                    </Button>
                  </>
                }
              />
            </div>
          </HandsBackFocus>
        )}
        <Disclosure flat title="Advanced" summary={access.passcode ? 'Passcode on' : undefined}>
          <Passcode set={access.passcode} onChange={onChange} />
        </Disclosure>
      </Disclosure>
    </div>
  );
}

/** What goes away with the focus in it gives the focus to `to`: on the page itself, one letter switches the microphone. */
function HandsBackFocus({ to, children }: { to: () => HTMLElement | null | undefined; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  // A layout effect's cleanup runs while what goes is still in the page, so it still has the focus.
  useLayoutEffect(() => {
    const el = box.current;
    return () => {
      if (el?.contains(document.activeElement)) to()?.focus();
    };
  }, []);
  return (
    <div ref={box} className="@container flex w-full flex-col items-start gap-3">
      {children}
    </div>
  );
}

/**
 * The switch is on while a passcode is set or wanted. What is typed lives here only, and is gone once the Room
 * says that a passcode is set.
 */
function Passcode({ set, onChange }: { set: boolean; onChange: (change: AccessChange) => void }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState(false);
  const [code, setCode] = useState('');
  const [hidden, setHidden] = useState(false);
  if (set && wanted) {
    setWanted(false);
    setCode('');
  }
  const theSwitch = () => box.current?.querySelector<HTMLElement>('[role="switch"]');
  const short = code.length < MIN_PASSCODE_LENGTH;
  const send = () => onChange({ passcode: code });

  function flip() {
    if (set) return onChange({ passcode: null });
    setWanted(!wanted);
    setCode('');
  }

  return (
    <div ref={box} className="flex flex-col gap-3 text-left">
      <Switch
        label="Ask guests for a passcode"
        hint={wanted ? 'Guests are asked for it once you press Set passcode.' : undefined}
        checked={set || wanted}
        onChange={flip}
      />
      {set && (
        <HandsBackFocus to={theSwitch}>
          <p className="text-sm/5 text-fg-2">A passcode is set. openMeet can’t show it again.</p>
          <Button kind="secondary" onClick={() => onChange({ passcode: null })}>
            Remove passcode
          </Button>
        </HandsBackFocus>
      )}
      {wanted && (
        <HandsBackFocus to={theSwitch}>
          <Field
            label="Passcode"
            hint="6 to 64 characters. Guests type it before they join. openMeet can’t show it again, so keep a copy."
            end={
              <Button
                kind="ghost"
                size="sm"
                icon={hidden ? 'visibility' : 'visibility_off'}
                aria-label={hidden ? 'Show passcode' : 'Hide passcode'}
                onClick={() => setHidden(!hidden)}
              >
                {/* At large text the icon alone leaves room to type. */}
                <span className="@max-[12rem]:hidden">{hidden ? 'Show' : 'Hide'}</span>
              </Button>
            }
          >
            {(control) => (
              <input
                {...control}
                type={hidden ? 'password' : 'text'}
                autoComplete="off"
                maxLength={MAX_PASSCODE_LENGTH}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !short && !isComposing(e)) send();
                }}
                className="h-full min-w-0 flex-1 bg-transparent font-mono outline-hidden"
              />
            )}
          </Field>
          <Button disabled={short} onClick={send}>
            Set passcode
          </Button>
        </HandsBackFocus>
      )}
    </div>
  );
}
