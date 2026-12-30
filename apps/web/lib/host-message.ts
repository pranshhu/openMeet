export type HostMessageKind = 'door' | 'locked-out';

/** What `Copy a message for the host` copies: a name and the room's link, never a passcode. */
export function hostMessage(kind: HostMessageKind, name: string, link: string): string {
  return kind === 'door'
    ? `Hi, I’m ${name} at the door of ${link}. Could you let me in?`
    : `Hi, I’m ${name}. I typed the passcode for ${link} wrong too many times. Could you send it to me again?`;
}
