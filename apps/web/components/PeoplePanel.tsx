'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { HelpAsk, WaitingPerson } from '@openmeet/protocol';
import type { RemotePeer } from '@/hooks/useRoom';
import { isStagePeer } from '@/lib/stage-peers';
import { announce } from '@/lib/announce';
import { copyText } from '@/lib/copy';
import { MenuRow } from './bar/MenuRow';
import { personTag } from './ChatPanel';
import { Icon } from './Icon';
import { knockLabel } from './KnockNotice';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/Button';
import { Callout } from './ui/Callout';
import { Chip } from './ui/Chip';
import { Menu } from './ui/Menu';

/** How long the line about the last ask or copy stays: it says what happened, not what is true from now on. */
const ASKED_LINE_MS = 8000;

/** What the host does about one person. */
export interface PeopleActions {
  onMessage(peerId: string): void;
  onMute(peerId: string): void;
  /** True when the ask went out. */
  onAsk(peerId: string, ask: HelpAsk): boolean;
  onRemove(peerId: string): void;
}

const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: 'nearest' });
const moreOf = (el: HTMLElement) => el.closest('li')?.querySelector<HTMLElement>('[aria-haspopup]');

const SECTION = 'text-xs/4 font-semibold text-fg-3';
// In px, as the sheet is (`useNarrow`): there a finger presses these.
const LIST = 'max-[639px]:[&_button]:min-h-11 max-[639px]:[&_button]:min-w-11';

/**
 * The People panel of the drawer and of a phone's sheet, which name it and close it: who waits at the door, who
 * is in the call and what holds for each, and a menu for each person.
 */
export function PeoplePanel({
  self,
  people,
  numbers,
  capabilities,
  recording,
  waiting = [],
  onAdmit,
  actions,
  children,
}: {
  /** This page's own person, a host; null draws no row for them. */
  self: { name: string; micOn: boolean; camOn: boolean; recorded: boolean } | null;
  people: RemotePeer[];
  /** The numbers this page gave people, the ones under To in chat. */
  numbers: Map<string, number>;
  capabilities?: Record<string, { mp4: boolean } | undefined> | undefined;
  /** A take is running or can still be resumed, so removing a recorded person ends their files here. */
  recording: boolean;
  waiting?: WaitingPerson[] | undefined;
  onAdmit?: ((peerId: string, admit: boolean) => void) | undefined;
  /** Left out, the list is one to read, of a page that cannot know who is recorded. */
  actions?: PeopleActions | undefined;
  /** Drawn under the list. */
  children?: ReactNode;
}): ReactNode {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  // The one menu or question that is open, by peer id. Asked in the row: a blocking dialog would stall this tab, which
  // writes the take.
  const [open, setOpen] = useState<{ peerId: string; what: 'menu' | 'mute' | 'remove' } | null>(null);
  const [askedLine, setAskedLine] = useState<{ before: string; name: string; after: string; failed: boolean } | null>(null);
  useEffect(() => {
    if (!askedLine) return;
    announce(askedLine.before + askedLine.name + askedLine.after, askedLine.failed ? 'assertive' : 'polite');
    const t = setTimeout(() => setAskedLine(null), ASKED_LINE_MS);
    return () => clearTimeout(t);
  }, [askedLine]);

  // A producer is in no file, and neither is a guest set as not recorded or whose browser makes no MP4. A host who
  // cannot record saves no one's.
  const isRecorded = (p: RemotePeer) =>
    self?.recorded !== false && p.role !== 'producer' && !p.notRecorded && (!!p.companion || capabilities?.[p.peerId]?.mp4 !== false);
  const recordingRuns = (p: RemotePeer) =>
    recording && isRecorded(p) && (!p.companion || !!p.presence?.screenSharing);

  // The person can leave or turn their microphone off, and the take can end behind the question about it. What comes
  // back must not bring it back.
  const asked = open && people.find((p) => p.peerId === open.peerId);
  if (open && !(asked && (open.what !== 'mute' || (recordingRuns(asked) && asked.presence?.micOn !== false)))) setOpen(null);

  // `Menu` leaves a press on the bar and on another row alone.
  useEffect(() => {
    if (open?.what !== 'menu') return;
    const row = panel.current?.querySelector('[role="menu"]')?.closest('li');
    const onClick = (e: MouseEvent) => {
      // A press on another row's button has opened that menu by now.
      if (!row?.contains(e.target as Node)) setOpen((now) => (now === open ? null : now));
    };
    window.addEventListener('click', onClick);
    return () => window.removeEventListener('click', onClick);
  }, [open]);

  /** To the selected tab, or to the sheet: on the page itself, one letter switches the microphone. */
  const focusPanel = () => {
    const home = panel.current?.closest<HTMLElement>('[role="tabpanel"], [role="dialog"]');
    (document.getElementById(home?.getAttribute('aria-labelledby') ?? '') ?? home)?.focus();
  };
  // Both run as the thing goes, while it is still in the page. When the whole panel goes, `panel` is empty by then and
  // the focus is the call's to place.
  const rowRef = useCallback(
    (row: HTMLLIElement) => () => {
      if (panel.current && row.contains(document.activeElement)) focusPanel();
    },
    []
  );
  const questionRef = useCallback((box: HTMLDivElement) => {
    // Not autoFocus: React runs this twice in development, and the focus has to come back.
    box.querySelector<HTMLElement>('[data-cancel]')?.focus();
    reveal(box);
    return () => {
      if (panel.current && box.contains(document.activeElement)) moreOf(box)?.focus();
    };
  }, []);

  function copyViewLink(name: string) {
    // origin+pathname is the plain invite link, whatever query this page has.
    void copyText(`${location.origin}${location.pathname}?view=guest&name=${encodeURIComponent(name)}`).then((ok) =>
      setAskedLine(
        ok
          ? { before: 'View link for ', name, after: ' copied.', failed: false }
          : { before: 'Couldn’t copy the view link for ', name, after: '.', failed: true }
      )
    );
  }

  function menuOf(p: RemotePeer, name: string, act: PeopleActions) {
    const press = (what: () => void) => () => {
      setOpen(null);
      what();
    };
    const ask = (what: HelpAsk) =>
      press(() =>
        setAskedLine(
          act.onAsk(p.peerId, what)
            ? { before: 'Asked ', name, after: '. They answer on their own screen.', failed: false }
            : { before: 'Could not ask ', name, after: '. Try again.', failed: true }
        )
      );
    return (
      <Menu
        open
        onClose={() => setOpen(null)}
        label={`Actions for ${name}`}
        // At large text the icons give their room to the words, which break and are never cut.
        className="[&_.truncate]:whitespace-normal [&_.truncate]:wrap-anywhere @max-[12rem]:[&_[role=menuitem]>:first-child]:hidden"
      >
        <div>
          {!p.companion && (
            <MenuRow icon="chat" onClick={press(() => act.onMessage(p.peerId))}>
              Message privately
            </MenuRow>
          )}
          {isStagePeer(p) && (
            <>
              <MenuRow
                icon="mic_off"
                unavailable={p.presence?.micOn === false ? 'Already muted' : undefined}
                note={isRecorded(p) ? 'Silences their recording during a take' : undefined}
                onClick={() =>
                  recordingRuns(p) ? setOpen({ peerId: p.peerId, what: 'mute' }) : press(() => act.onMute(p.peerId))()
                }
              >
                Mute
              </MenuRow>
              <MenuRow icon="mic" onClick={ask('microphone')}>
                Ask to switch microphone
              </MenuRow>
              {!p.audioOnly && (
                <MenuRow icon="videocam" onClick={ask('camera')}>
                  Ask to switch camera
                </MenuRow>
              )}
            </>
          )}
          <MenuRow icon="refresh" onClick={ask('reconnect')}>
            Ask to restart connection
          </MenuRow>
          {isStagePeer(p) && p.role === 'guest' && p.name?.trim() && (
            <MenuRow
              icon="link"
              trailing={<span className="font-mono text-xs/4 font-medium text-fg-3">for OBS</span>}
              onClick={press(() => copyViewLink(name))}
            >
              Copy view link
            </MenuRow>
          )}
        </div>
        <div className="mt-2 border-t border-hairline pt-2 max-[639px]:mt-1 max-[639px]:pt-1">
          <MenuRow icon="person_remove" danger onClick={() => setOpen({ peerId: p.peerId, what: 'remove' })}>
            Remove from call
          </MenuRow>
        </div>
      </Menu>
    );
  }

  function questionOf(p: RemotePeer, name: string, act: PeopleActions, remove: boolean) {
    return (
      <div ref={questionRef} role="group" aria-labelledby={`${id}-title`} className="mt-1 mb-2">
        <Callout
          kind={remove ? 'danger' : 'warn'}
          title={
            <span id={`${id}-title`}>
              {remove ? 'Remove ' : 'Mute '}
              <bdi>{name}</bdi>?
            </span>
          }
          actions={
            // Cancel is last, on the side of the row's own button: a second press there never confirms.
            <>
              <Button
                kind={remove ? 'danger' : 'secondary'}
                aria-label={remove ? `Remove ${name} from the call` : `Mute ${name}`}
                onClick={(e) => {
                  // The menu lay here: this is the second press of a double-click on its row, and it took the focus too.
                  if (e.detail > 1) return void (e.currentTarget.nextElementSibling as HTMLElement).focus();
                  // Said here too: Safari gives a pressed button no focus that could be handed on.
                  if (remove) focusPanel();
                  else moreOf(e.currentTarget)?.focus();
                  setOpen(null);
                  if (remove) act.onRemove(p.peerId);
                  else act.onMute(p.peerId);
                }}
              >
                {remove ? 'Remove' : 'Mute'}
              </Button>
              <Button
                kind="ghost"
                data-cancel=""
                aria-describedby={`${id}-title ${id}-text`}
                onClick={(e) => {
                  moreOf(e.currentTarget)?.focus();
                  setOpen(null);
                }}
              >
                Cancel
              </Button>
            </>
          }
        >
          <span id={`${id}-text`}>
            {!remove
              ? 'Their recording is silent until they unmute.'
              : recordingRuns(p)
                ? 'Their recording here ends now, and their tab can’t rejoin this call.'
                : 'Their tab can’t rejoin this call.'}
          </span>
        </Callout>
      </div>
    );
  }

  function personOf(p: RemotePeer) {
    const name = p.name || 'Guest';
    const what = open?.peerId === p.peerId ? open.what : null;
    return (
      <li key={p.peerId} ref={rowRef} data-picker-container="" className="relative">
        <Person
          name={name}
          chip={p.companion ? 'Present only' : personTag(p.peerId, p.role ?? 'guest', numbers)}
          // Until their first presence arrives a person counts as unmuted.
          micOn={isStagePeer(p) ? p.presence?.micOn !== false : null}
          camOn={isStagePeer(p) && !p.audioOnly ? p.presence?.camOn !== false : null}
          recorded={!isRecorded(p) ? 'Not recorded' : !actions ? undefined : p.companion ? 'Screen recorded in takes' : 'Recorded in takes'}
          open={!!what}
        >
          {actions && (
            <Button
              kind="ghost"
              icon="more_horiz"
              aria-haspopup="menu"
              aria-expanded={what === 'menu'}
              onClick={() => setOpen(what === 'menu' ? null : { peerId: p.peerId, what: 'menu' })}
            >
              <span className="sr-only">More for {name}</span>
            </Button>
          )}
        </Person>
        {actions && what === 'menu' && (
          // Over the rows below in the drawer. A sheet is no higher than what is in it, so there it pushes them down, and
          // it has no margins of its own: that is what lets the longest one be seen whole.
          <div
            ref={reveal}
            className="@container z-10 rounded-2xl border border-hairline bg-float shadow-elev min-[640px]:absolute min-[640px]:top-full min-[640px]:right-0 min-[640px]:mb-2 min-[640px]:w-70 min-[640px]:max-w-full min-[640px]:scroll-my-2 min-[640px]:p-2"
          >
            {menuOf(p, name, actions)}
          </div>
        )}
        {actions && what && what !== 'menu' && questionOf(p, name, actions, what === 'remove')}
      </li>
    );
  }

  return (
    // As high as the drawer's panel, so that it is what scrolls, a menu under the last row included.
    <div
      ref={panel}
      // Nothing in a list to read takes the focus, and a keyboard could not scroll it.
      tabIndex={actions ? undefined : 0}
      className="relative flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-4 focus-visible:-outline-offset-2 [scrollbar-color:var(--edge)_transparent] [scrollbar-width:thin]"
    >
      {waiting.length > 0 && (
        <div>
          <h3 id={`${id}-waiting`} className={SECTION}>{`Waiting · ${waiting.length}`}</h3>
          <ul aria-labelledby={`${id}-waiting`} className={`mt-2 flex flex-col gap-2 ${LIST}`}>
            {waiting.map((p) => {
              const label = knockLabel(p);
              const admit = (letIn: boolean) => (e: { detail: number }) => {
                // The second press of a double-click lands on the next person, who has moved up.
                if (e.detail > 1) return;
                focusPanel();
                onAdmit?.(p.peerId, letIn);
              };
              return (
                <li
                  key={p.peerId}
                  ref={rowRef}
                  className="flex flex-wrap items-center gap-3 rounded-2xl border border-hairline bg-control p-3"
                >
                  <Avatar name={p.displayName || 'Guest'} />
                  <p className="min-w-0 flex-[1_1_6rem] text-sm/5 font-semibold wrap-anywhere">
                    <bdi>{label}</bdi> wants to join
                  </p>
                  {onAdmit && (
                    <div className="ml-auto flex flex-wrap gap-1">
                      <Button size="sm" aria-label={`Let in ${label}`} onClick={admit(true)}>
                        Let in
                      </Button>
                      <Button kind="ghost" size="sm" aria-label={`Refuse ${label}`} onClick={admit(false)}>
                        Refuse
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div>
        {/* The number in the status bar: a second device is listed and not counted. */}
        <h3 id={`${id}-in`} className={SECTION}>{`In the call · ${1 + people.filter((p) => !p.companion).length}`}</h3>
        <ul aria-labelledby={`${id}-in`} className={`mt-1 ${LIST}`}>
          {self && (
            <li>
              <Person
                name={self.name}
                you
                chip="Host"
                micOn={self.micOn}
                camOn={self.camOn}
                recorded={!self.recorded ? 'Not recorded' : actions && 'Recorded in takes'}
              />
            </li>
          )}
          {people.map(personOf)}
        </ul>
        {askedLine && (
          <p className="mt-2 text-sm/5 text-fg-2 wrap-anywhere">
            {askedLine.before}
            <bdi>{askedLine.name}</bdi>
            {askedLine.after}
          </p>
        )}
      </div>
      {children && <div className="mt-auto">{children}</div>}
    </div>
  );
}

/** One person: the group's name says in words what the row draws. A device is on, off, or null for none. */
function Person({
  name,
  you,
  chip,
  micOn,
  camOn,
  recorded,
  open,
  children,
}: {
  name: string;
  you?: boolean;
  chip: string;
  micOn: boolean | null;
  camOn: boolean | null;
  recorded: 'Recorded in takes' | 'Screen recorded in takes' | 'Not recorded' | undefined;
  /** Their menu or a question about them is open. */
  open?: boolean;
  children?: ReactNode;
}): ReactNode {
  const label = !you ? name : name ? `${name} (you)` : 'You';
  const device = (what: string, on: boolean | null) => (on === null ? `no ${what}` : `${what} ${on ? 'on' : 'off'}`);
  return (
    <div
      role="group"
      aria-label={`${label}, ${chip}: ${device('microphone', micOn)}, ${device('camera', camOn)}${recorded ? `, ${recorded.toLowerCase()}` : ''}`}
      className={`@container -mx-2 flex items-center gap-3 rounded-lg px-2 py-2 ${open ? 'bg-control' : ''}`}
    >
      {/* At large text the name needs its room. */}
      <span className="flex @max-[12rem]:hidden">
        <Avatar name={label} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-sm/5 font-semibold wrap-anywhere">
          {name && <bdi>{name}</bdi>}
          {you && (name ? ' (you)' : 'You')}
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm/5 text-fg-2">
          <Chip kind="role">{chip}</Chip>
          <Icon name={micOn ? 'mic' : 'mic_off'} size={16} className="shrink-0" />
          <Icon name={camOn ? 'videocam' : 'videocam_off'} size={16} className="shrink-0" />
          {recorded && (
            <span className="inline-flex items-center gap-1">
              {recorded === 'Recorded in takes' && <Icon name="check" size={16} className="shrink-0" />}
              {recorded}
            </span>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}
