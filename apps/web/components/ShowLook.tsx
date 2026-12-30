'use client';

import { useId, useState } from 'react';
import { LOOK_ACCENTS, isLookAccent, type LookAccent } from '@openmeet/protocol';
import { ACCENT_HEX, logoFrom, lookFrom, readLook, saveLook } from '@/lib/look';
import { Icon } from '@/components/Icon';

const LABEL: Record<LookAccent, string> = {
  blue: 'Blue',
  red: 'Red',
  green: 'Green',
  yellow: 'Yellow',
  purple: 'Purple',
  pink: 'Pink',
};

const SWATCHES: readonly { value: '' | LookAccent; label: string }[] = [
  { value: '', label: 'No colour' },
  ...LOOK_ACCENTS.map((a) => ({ value: a, label: LABEL[a] })),
];

const BUTTON =
  'flex min-h-11 cursor-pointer items-center rounded-lg border border-edge px-3 py-2 text-base text-link hover:bg-hover focus-within:border-ring focus-within:ring-1 focus-within:ring-ring sm:text-sm';

/**
 * The colour of the name tags and the logo, chosen in the host's lobby. Each is
 * saved when chosen and sent to the room by the call page when this tab joins,
 * so a change after joining waits for the next join.
 */
export function ShowLook({ slug }: { slug: string }) {
  const groupId = useId();
  const radioName = useId();
  const [look, setLook] = useState(() => readLook(slug));
  const [refused, setRefused] = useState(false);

  // Built from what is saved, so a colour picked while a picture is still
  // being read is not lost.
  function change(patch: { accent?: LookAccent | undefined; logo?: string | undefined }) {
    const next = lookFrom({ ...readLook(slug), ...patch });
    setLook(next);
    saveLook(slug, next);
  }

  async function pickLogo(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const logo = await logoFrom(file);
    setRefused(logo === null);
    if (logo !== null) change({ logo });
  }

  return (
    <div className="flex w-full flex-col gap-3 text-left">
      <div className="flex flex-col gap-1.5">
        <span id={groupId} className="text-sm/5 font-semibold text-fg">
          Name tag colour
        </span>
        <div role="radiogroup" aria-labelledby={groupId} className="flex flex-wrap">
          {SWATCHES.map((s) => {
            const checked = (look.accent ?? '') === s.value;
            const isNone = s.value === '';
            return (
              <label key={s.value || 'none'} className="relative inline-flex cursor-pointer items-center justify-center p-1.5">
                <input
                  type="radio"
                  name={radioName}
                  value={s.value}
                  checked={checked}
                  aria-label={s.label}
                  aria-describedby="show-look-hint"
                  onChange={() => change({ accent: isLookAccent(s.value) ? s.value : undefined })}
                  style={s.value === '' ? undefined : { backgroundColor: ACCENT_HEX[s.value] }}
                  className={`size-8 cursor-pointer appearance-none rounded-full forced-color-adjust-none ${
                    isNone
                      ? checked
                        ? 'border-2 border-fg bg-control ring-2 ring-gap ring-inset'
                        : 'border border-edge bg-control'
                      : checked
                        ? 'border-2 border-fg ring-2 ring-gap ring-inset'
                        : 'border-2 border-transparent'
                  }`}
                />
                {checked && (
                  <Icon
                    name="check"
                    size={16}
                    className={`pointer-events-none absolute ${isNone ? 'text-fg' : 'text-(--stage-0)'}`}
                  />
                )}
              </label>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {look.logo && <img src={look.logo} alt="Your logo" className="h-10 w-auto max-w-24 object-contain" />}
        <label className={BUTTON}>
          {look.logo ? 'Change logo' : 'Add a logo'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-describedby="show-look-hint"
            onChange={(e) => void pickLogo(e.currentTarget)}
            className="sr-only"
          />
        </label>
        {look.logo && (
          <button type="button" onClick={() => change({ logo: undefined })} className={BUTTON}>
            Remove logo
          </button>
        )}
      </div>
      {refused && (
        <p role="alert" className="px-1 text-xs leading-relaxed text-rec">
          Could not use that picture. Try a PNG or a JPEG.
        </p>
      )}
      <p id="show-look-hint" className="text-xs leading-relaxed text-fg-2">
        Everyone in the call sees these. To change them, leave and join again.
      </p>
    </div>
  );
}
