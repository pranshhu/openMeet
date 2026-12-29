'use client';

import { setSpeaker, speakersIn } from '@/lib/speaker';
import { useSpeakerId } from '@/hooks/use-speaker';
import { MenuRow, MenuSection } from './bar/MenuRow';

/**
 * The speaker choice as a section of the call's microphone menu. Nothing where the
 * browser names no output it can switch to.
 */
export function SpeakerRow({ devices }: { devices: readonly MediaDeviceInfo[] }) {
  const speaker = useSpeakerId();
  const speakers = speakersIn(devices);
  if (speakers.length === 0) return null;
  return (
    <MenuSection title="Speaker">
      {[{ deviceId: '', label: 'System default' }, ...speakers].map((d, i) => (
        <MenuRow
          key={d.deviceId}
          role="menuitemradio"
          checked={d.deviceId === speaker}
          onClick={() => setSpeaker(d.deviceId)}
        >
          {d.label || `Speaker ${i}`}
        </MenuRow>
      ))}
    </MenuSection>
  );
}
