'use client';

import { useState } from 'react';
import { ROOM_TTL_MS } from '@openmeet/protocol';
import { getRoom } from '@/lib/api';
import { SESSION_MS, buildIcs, googleCalendarUrl, outlookCalendarUrl } from '@/lib/calendar-invite';
import { Button } from './ui/Button';

/**
 * A calendar entry for a session in this room: a file any calendar opens, plus
 * Google Calendar and Outlook forms filled in. All are made in the page. Nothing
 * is stored, and the room is told nothing: it knows no date.
 */
export function CalendarInvite({ slug }: { slug: string }) {
  const [when, setWhen] = useState('');
  const [closesAt, setClosesAt] = useState<'idle' | 'checking' | 'failed' | number>('idle');
  // The picker's value names no zone, so it is read on this computer's clock.
  const startMs = when ? new Date(when).getTime() : NaN;
  // The whole hour has to fit, so a guest who joins late still finds the room.
  const tooLate = typeof closesAt === 'number' && startMs + SESSION_MS > closesAt;
  // origin+pathname is the plain invite link, whatever query this page has.
  // Read only once an entry can be made, which no server render reaches.
  const link =
    typeof closesAt === 'number' && Number.isFinite(startMs) && !tooLate
      ? `${location.origin}${location.pathname}`
      : null;

  function ask() {
    setClosesAt((prev) => (typeof prev === 'number' ? prev : 'checking'));
    getRoom(slug).then(
      // The answer is the server's: only a real time counts, and no room stays
      // open longer than ROOM_TTL_MS from now.
      (room) =>
        setClosesAt(
          room && Number.isFinite(room.expires_at)
            ? Math.min(room.expires_at, Date.now() + ROOM_TTL_MS)
            : 'failed'
        ),
      () => setClosesAt('failed')
    );
  }

  return (
    <div className="flex w-full flex-col gap-3 text-left">
      <label className="flex flex-col gap-2 text-left text-sm/5 font-semibold text-fg">
        Session start
        <input
          type="datetime-local"
          value={when}
          onFocus={ask}
          onChange={(e) => {
            setWhen(e.target.value);
            if (closesAt === 'failed') ask();
          }}
          className="h-12 w-full rounded-lg border border-edge bg-control px-4 text-sm/5 font-normal text-fg outline-hidden focus:border-ring focus:ring-1 focus:ring-ring pointer-coarse:text-base/6"
        />
      </label>
      {/* Always mounted so a screen reader announces the server's answer when it arrives. */}
      <p
        role="status"
        className={`text-sm/5 leading-relaxed ${closesAt === 'failed' ? 'text-rec' : 'text-fg-2'}`}
      >
        {closesAt === 'idle'
          ? ''
          : closesAt === 'checking'
            ? 'Checking how long this room stays open…'
            : closesAt === 'failed'
              ? 'Couldn’t check how long this room stays open. Change the time to try again.'
              : `This room is open until ${new Date(closesAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. A room closes 30 days after its last call.`}
      </p>
      {tooLate && (
        // Inserted, not toggled, so a screen reader announces it.
        <p role="alert" className="text-sm/5 leading-relaxed text-rec">
          That is after this room closes. Pick an earlier time, or join the room once: it then stays
          open for 30 days from that call.
        </p>
      )}
      {link && (
        <div className="flex flex-col gap-2">
          <Button
            kind="secondary"
            block
            icon="event"
            href={googleCalendarUrl(link, startMs)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Add to Google Calendar
          </Button>
          <Button
            kind="secondary"
            block
            icon="event"
            href={outlookCalendarUrl(link, startMs)}
            target="_blank"
            rel="noopener noreferrer"
          >
            Add to Outlook
          </Button>
          <Button
            kind="secondary"
            block
            icon="download"
            href={`data:text/calendar;charset=utf-8,${encodeURIComponent(buildIcs(link, startMs))}`}
            download={`openmeet-${slug}.ics`}
          >
            Download .ics
          </Button>
        </div>
      )}
      <p className="text-sm/5 leading-relaxed text-fg-2">
        The calendar entry lasts one hour and holds the room link. Anyone who can read it has the link.
        On the day, open the room in this browser: you are its host only here.
      </p>
    </div>
  );
}
