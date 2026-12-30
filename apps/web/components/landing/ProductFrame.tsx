import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/Icon';

function Key({
  icon,
  label,
  className = 'w-18 rounded-lg',
}: {
  icon: IconName;
  label: string;
  className?: string;
}): ReactNode {
  return (
    <span className={`flex h-16 flex-col items-center justify-center gap-1 bg-control text-xs/4 ${className}`}>
      <Icon name={icon} className={icon === 'call_end' ? 'text-rec' : ''} />
      <span className="text-fg-2">{label}</span>
    </span>
  );
}

function SplitKey({ icon, label, phone = false }: { icon: IconName; label: string; phone?: boolean }): ReactNode {
  return (
    <span className={`flex shrink-0 gap-px ${phone ? 'w-[110px]' : ''}`}>
      <Key icon={icon} label={label} className={phone ? 'flex-1 rounded-l-lg' : 'w-18 rounded-l-lg'} />
      <span className={`flex items-center justify-center rounded-r-lg bg-control text-fg-2 ${phone ? 'w-11' : 'w-6'}`}>
        <Icon name="expand_more" size={20} />
      </span>
    </span>
  );
}

function Tile({
  name,
  host = false,
  lane = false,
  className,
}: {
  name: string;
  host?: boolean;
  lane?: boolean;
  className: string;
}): ReactNode {
  return (
    <div
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-hairline bg-linear-to-b from-hover to-control ${className}`}
    >
      <Icon name="person" size={64} className="opacity-14" />
      {lane && (
        <span className="absolute top-3 right-3 flex h-7 items-center gap-2 rounded-full bg-scrim px-3 font-mono text-sm/5 font-medium">
          <span className="size-2 rounded-full bg-ok" />
          <span>1.2 GB</span>
        </span>
      )}
      <span className="absolute bottom-3 left-3 flex h-7 items-center gap-2 rounded-lg bg-scrim px-3 text-sm/5 font-semibold">
        {host && (
          <span className="flex h-5 items-center rounded-lg bg-primary px-2 text-xs/4 text-primary-fg">Host</span>
        )}
        <span>{name}</span>
      </span>
    </div>
  );
}

function StatusBar({ className, room, tracks }: { className: string; room?: ReactNode; tracks?: ReactNode }): ReactNode {
  return (
    <div className={`grid shrink-0 grid-cols-[1fr_auto_1fr] items-center border-b border-hairline bg-surface ${className}`}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-control">
          <span className="size-3 rounded-full bg-fg" />
        </span>
        {room}
      </div>
      <span className="flex h-8 items-center gap-2 rounded-full bg-rec-fill pr-4 pl-3 text-sm/5 text-on-fill">
        <span className="size-2 rounded-full bg-on-fill" />
        <span className="font-semibold">REC</span>
        <span className="font-mono font-medium">00:12:31</span>
        <span>·</span>
        <span>Take 2</span>
      </span>
      <div className="flex min-w-0 items-center justify-end gap-4 text-sm/5 font-semibold">
        {tracks}
        <span className="flex items-center gap-1 text-fg-2">
          <Icon name="people" size={20} />
          <span>2</span>
        </span>
      </div>
    </div>
  );
}

const BOX = 'max-w-full min-w-0 overflow-hidden rounded-2xl border border-(--desk-line) bg-bg';

/** A picture of a recording in progress, on the landing page: nothing in it can be pressed, focused or read out. */
export function ProductFrame(): ReactNode {
  return (
    <div aria-hidden="true" inert className="theme-dark min-w-0 whitespace-nowrap xl:mt-2 xl:flex-1">
      <div className={`hidden w-[736px] sm:block ${BOX}`}>
        <div className="flex h-[454px] w-[734px] flex-col">
          <StatusBar
            className="h-14 px-4"
            room={
              <span className="flex h-8 items-center gap-1 rounded-lg border border-hairline bg-control px-3 font-mono text-sm/5 font-medium">
                <Icon name="meeting_room" size={16} className="text-fg-2" />
                <span>my-show</span>
              </span>
            }
            tracks={
              <span className="flex items-center gap-2 px-3">
                <span className="size-2 rounded-full bg-ok" />
                <span>All tracks receiving</span>
                <Icon name="expand_more" size={16} />
              </span>
            }
          />
          <div className="flex h-[328px] shrink-0 items-center justify-center gap-3 border-2 border-rec">
            <Tile name="Sam Rivera" lane className="h-[194px] w-[345px]" />
            <Tile name="Maya Chen (you)" host lane className="h-[194px] w-[345px]" />
          </div>
          {/* Packed to the right, so the left edge cuts the bar in the gap before Chat and no key is cut in half. */}
          <div className="relative flex h-22 shrink-0 items-center justify-end gap-8 border-t border-hairline bg-surface pr-48">
            <div className="flex shrink-0 gap-2">
              <SplitKey icon="mic" label="Mic" />
              <SplitKey icon="videocam" label="Camera" />
              <SplitKey icon="present_to_all" label="Share" />
            </div>
            <div className="flex shrink-0 gap-2">
              <Key icon="chat" label="Chat" />
              <Key icon="people" label="People" />
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Key icon="bookmark" label="Marker" />
              <span className="flex h-12 items-center gap-2 rounded-full bg-primary pr-6 pl-4 text-base/6 font-semibold text-primary-fg">
                <Icon name="stop" size={20} />
                <span>End &amp; save</span>
              </span>
            </div>
            <Key icon="more_horiz" label="More" className="w-18 shrink-0 rounded-lg" />
            <Key icon="call_end" label="Leave" className="absolute top-3 right-4 w-18 rounded-lg" />
          </div>
        </div>
      </div>
      <div className={`w-[358px] sm:hidden ${BOX}`}>
        <div className="flex h-[341px] w-[356px] flex-col">
          <StatusBar className="h-12 px-3" />
          <div className="flex min-h-0 flex-1 justify-center border-2 border-rec pt-3.5">
            <Tile name="Maya Chen" host className="h-[182px] w-[324px]" />
          </div>
          <div className="flex h-20 shrink-0 items-center gap-1 border-t border-hairline bg-surface px-2">
            <Key icon="mic" label="Mic" className="flex-1 rounded-lg" />
            <SplitKey icon="videocam" label="Camera" phone />
            <Key icon="chat" label="Chat" className="flex-1 rounded-lg" />
            <Key icon="more_horiz" label="More" className="flex-1 rounded-lg" />
            <Key icon="call_end" label="Leave" className="flex-1 rounded-lg" />
          </div>
        </div>
      </div>
    </div>
  );
}
