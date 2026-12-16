import { afterEach, describe, expect, it } from 'vitest';
import { axe } from './helpers/axe';

function mount(html: string): HTMLElement {
  const container = document.createElement('div');
  container.innerHTML = html;
  document.body.append(container);
  return container;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('axe in component tests', () => {
  it('finds nothing in a button that has a name', async () => {
    expect(await axe(mount('<button type="button">Save</button>'))).toHaveNoViolations();
  });

  it('flags a picture with no alt text, so a clean result means something', async () => {
    expect(await axe(mount('<img src="room.png">'))).not.toHaveNoViolations();
  });
});
