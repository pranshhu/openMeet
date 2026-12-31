import type { ReactNode } from 'react';
import { isRecordingSupported } from '@/lib/recorder';
import { Icon } from '@/components/Icon';
import { RecBadge } from '@/components/ui/RecBadge';

export function RecordingDisclosure({
  isHost,
  presenting = false,
}: {
  isHost: boolean;
  presenting?: boolean | undefined;
}): ReactNode {
  const canRecord = isRecordingSupported();
  return (
    <div className="flex w-full items-start gap-3 rounded-2xl border border-hairline bg-control p-4 text-left">
      <Icon name={presenting ? 'present' : 'videocam'} size={24} className="shrink-0 text-fg-2" />
      <div className="@container flex min-w-0 flex-1 flex-col items-start gap-3">
        <p className="text-base/6 text-fg">
          {isHost ? (
            <>
              You can record this call. Files save straight to your computer&nbsp;— nothing is
              uploaded&nbsp;— and everyone is told on screen when recording starts.
            </>
          ) : presenting ? (
            canRecord ? (
              'The host may record this call. Your shared screen and chat are saved on the host’s computer, not on a server. When it can, this browser also keeps a safety copy, which you can delete. You’ll see a red REC badge while recording.'
            ) : (
              'The host may record this call. This browser can’t record, so your shared screen is not saved. Your chat is saved on the host’s computer, not on a server. You’ll see a red REC badge while recording.'
            )
          ) : canRecord ? (
            'The host may record this call. Your camera, mic, chat and any screen you share are saved on the host’s computer, not on a server. When it can, this browser also keeps a safety copy, which you can delete. You’ll see a red REC badge while recording.'
          ) : (
            'The host may record this call. This browser can’t record, so your camera, mic and any screen you share are not saved. Your chat is saved on the host’s computer, not on a server. You’ll see a red REC badge while recording.'
          )}
        </p>
        {!isHost && (
          <span aria-hidden="true" className="hidden @min-[10rem]:inline-flex">
            <RecBadge state="recording" time="00:12:31" />
          </span>
        )}
      </div>
    </div>
  );
}
