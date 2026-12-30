import type { ReactNode } from 'react';

export function RecordingDisclosure({
  isHost,
  presenting = false,
}: {
  isHost: boolean;
  presenting?: boolean | undefined;
}): ReactNode {
  return (
    <p className="text-[13px] leading-relaxed text-[#5f6368]">
      {isHost ? (
        <>
          You can record this call. Files save straight to your computer&nbsp;— nothing is
          uploaded&nbsp;— and everyone is told on screen when recording starts.
        </>
      ) : (
        <>
          The host can record this call. If they do, your {presenting ? 'shared screen and chat are' : 'camera, mic, chat and any screen you share are'} written
          straight to <strong>their computer</strong>&nbsp;— nothing is uploaded to a server,
          and you’ll be told on screen the moment it starts.
        </>
      )}
    </p>
  );
}
