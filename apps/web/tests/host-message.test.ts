import { describe, it, expect } from 'vitest';
import { hostMessage } from '@/lib/host-message';

const link = 'https://openmeet.example/r/abc-defg-hij/';

describe('hostMessage', () => {
  it('door: asks the host to let this person in, by name and room link', () => {
    expect(hostMessage('door', 'Bo', link)).toBe(
      'Hi, I’m Bo at the door of https://openmeet.example/r/abc-defg-hij/. Could you let me in?'
    );
  });

  it('locked-out: asks the host to send the passcode again, by name and room link', () => {
    expect(hostMessage('locked-out', 'Bo', link)).toBe(
      'Hi, I’m Bo. I typed the passcode for https://openmeet.example/r/abc-defg-hij/ wrong too many times. Could you send it to me again?'
    );
  });

  it('locked: asks the host to unlock the room, by name and room link', () => {
    expect(hostMessage('locked', 'Bo', link)).toBe(
      'Hi, I’m Bo. https://openmeet.example/r/abc-defg-hij/ is locked. Could you unlock it so I can join?'
    );
  });

  it('full: asks the host to make space, by name and room link', () => {
    expect(hostMessage('full', 'Bo', link)).toBe(
      'Hi, I’m Bo. https://openmeet.example/r/abc-defg-hij/ is full. Could you make space so I can join?'
    );
  });

  it('cut: asks a guest to send the rest from the same browser, by name when there is one', () => {
    const rest =
      'part of your recording didn’t reach my computer. Your browser may still have all of it. Open https://openmeet.example/r/abc-defg-hij/ in the same browser, press Send to host, then join and keep that tab open until it’s sent.';
    expect(hostMessage('cut', 'Sam', link)).toBe(`Hi Sam, ${rest}`);
    expect(hostMessage('cut', '', link)).toBe(`Hi, ${rest}`);
  });

  it('went-wrong: tells the host what happened to a recording, with the reason only when there is one', () => {
    const start = 'Hi, I’m Sam. Something went wrong with my recording in https://openmeet.example/r/abc-defg-hij/';
    expect(hostMessage('went-wrong', 'Sam', link, 'The encoder stopped')).toBe(
      `${start} (The encoder stopped). I’m keeping my tab open.`
    );
    expect(hostMessage('went-wrong', 'Sam', link)).toBe(`${start}. I’m keeping my tab open.`);
  });

  it('holds the name and the link as given, nothing else', () => {
    const text = hostMessage('door', 'Ana María', 'http://localhost:3000/r/my-show/');
    expect(text).toContain('Ana María');
    expect(text).toContain('http://localhost:3000/r/my-show/');
    expect(text).not.toMatch(/passcode/i);
  });
});
