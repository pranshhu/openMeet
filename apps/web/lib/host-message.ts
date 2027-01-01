export type HostMessageKind = 'door' | 'locked-out' | 'locked' | 'full' | 'cut' | 'went-wrong';

/** What `Copy a message for the host` copies: a name and the room's link, never a passcode. `cut` is for a guest: the name is theirs, or ''. `reason` is for `went-wrong`: what the browser said. */
export function hostMessage(kind: HostMessageKind, name: string, link: string, reason?: string): string {
  switch (kind) {
    case 'door':
      return `Hi, I’m ${name} at the door of ${link}. Could you let me in?`;
    case 'locked-out':
      return `Hi, I’m ${name}. I typed the passcode for ${link} wrong too many times. Could you send it to me again?`;
    case 'locked':
      return `Hi, I’m ${name}. ${link} is locked. Could you unlock it so I can join?`;
    case 'full':
      return `Hi, I’m ${name}. ${link} is full. Could you make space so I can join?`;
    case 'cut':
      return `Hi${name && ` ${name}`}, part of your recording didn’t reach my computer. Your browser may still have all of it. Open ${link} in the same browser, press Send to host, then join and keep that tab open until it’s sent.`;
    case 'went-wrong':
      return `Hi, I’m ${name}. Something went wrong with my recording in ${link}${reason ? ` (${reason})` : ''}. I’m keeping my tab open.`;
  }
}
