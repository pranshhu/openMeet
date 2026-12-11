import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { Icon, type IconName } from '@/components/Icon';
import { axe } from './helpers/axe';

afterEach(cleanup);

const markup = (name: IconName) => render(<Icon name={name} />).container.innerHTML;

// The names the redesigned screens draw that Icon.tsx lacked (thoughts/redesign/ds/icons.js).
const ADDED: IconName[] = [
  'add', 'add_photo_alternate', 'arrow_back', 'arrow_forward', 'cast', 'check_circle', 'cloud_off', 'description',
  'download', 'error', 'event', 'expand_less', 'expand_more', 'flip', 'graphic_eq', 'hourglass_empty', 'info', 'key',
  'keyboard', 'link', 'link_off', 'lock', 'meeting_room', 'more_horiz', 'music_note', 'person', 'person_add',
  'person_off', 'person_remove', 'picture_in_picture_alt', 'play_arrow', 'refresh', 'schedule', 'screen_share', 'send',
  'slideshow', 'speaker', 'stop_screen_share', 'tab', 'tune', 'vertical_align_bottom', 'vertical_align_top',
  'visibility', 'visibility_off', 'volume_up', 'warning', 'wifi_off',
];

describe('Icon', () => {
  it.each<[IconName, IconName]>([
    ['present_to_all', 'present'],
    ['content_copy', 'copy'],
    ['fiber_manual_record', 'record'],
    ['pan_tool', 'hand'],
    ['subject', 'script'],
  ])('the design system’s %s draws the app’s %s', (alias, name) => {
    expect(markup(alias)).toBe(markup(name));
  });

  it('keeps record a circle and stop a rect', () => {
    expect(render(<Icon name="record" />).container.querySelector('svg > circle')).not.toBeNull();
    expect(render(<Icon name="stop" />).container.querySelector('svg > rect')).not.toBeNull();
  });

  it('adds the 47 names the screens draw, each hidden from assistive technology', async () => {
    expect(new Set(ADDED).size).toBe(47);
    const { container } = render(
      <button type="button" aria-label="Every added icon">
        {ADDED.map((name) => (
          <Icon key={name} name={name} />
        ))}
      </button>,
    );
    expect(await axe(container)).toHaveNoViolations();
  });

  it.each(ADDED)('%s draws a shape', (name) => {
    const svg = render(<Icon name={name} />).container.querySelector('svg')!;
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    const path = svg.querySelector('path');
    expect(path?.getAttribute('d')).toMatch(/^[Mm][\d.-]/);
  });

  it('draws a different shape for each added name', () => {
    expect(new Set(ADDED.map(markup)).size).toBe(ADDED.length);
  });
});
