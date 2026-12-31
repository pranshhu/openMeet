export type HostMessageKind = 'door' | 'locked-out' | 'locked' | 'full';

/** What `Copy a message for the host` copies: a name and the room's link, never a passcode. */
export function hostMessage(kind: HostMessageKind, name: string, link: string): string {
  switch (kind) {
    case 'door':
      return `Hi, I’m ${name} at the door of ${link}. Could you let me in?`;
    case 'locked-out':
      return `Hi, I’m ${name}. I typed the passcode for ${link} wrong too many times. Could you send it to me again?`;
    case 'locked':
      return `Hi, I’m ${name}. ${link} is locked. Could you unlock it so I can join?`;
    case 'full':
      return `Hi, I’m ${name}. ${link} is full. Could you make space so I can join?`;
  }
}
