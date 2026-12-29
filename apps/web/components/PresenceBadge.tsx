'use client';

import { Icon } from './Icon';

// Camera off and Sharing screen are for a screen reader only: the tile's circle and the stage already show them.
export function PresenceBadge({
  camOn,
  screenSharing,
  handRaised = false,
}: {
  camOn: boolean;
  screenSharing: boolean;
  /** This person has a hand raised: they are waiting to speak. */
  handRaised?: boolean | undefined;
}) {
  return (
    <>
      {handRaised && (
        <span
          role="img"
          aria-label="Hand raised"
          title="Hand raised"
          className="flex size-6 items-center justify-center gap-1 rounded-full bg-(--white) text-sm/5 font-semibold whitespace-nowrap text-(--stage-0) @[320px]:h-7 @[320px]:w-auto @[320px]:pl-2 @[320px]:pr-3"
        >
          <Icon name="hand" size={16} />
          <span className="hidden @[320px]:inline">Hand raised</span>
        </span>
      )}
      {!camOn && <span role="img" aria-label="Camera off" className="sr-only" />}
      {screenSharing && <span role="img" aria-label="Sharing screen" className="sr-only" />}
    </>
  );
}
