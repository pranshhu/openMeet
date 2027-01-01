'use client';

import { ControlButton } from '../ControlButton';

export interface PanelKeysProps {
  chat: { open: boolean; unread: number; onToggle(): void };
  people: { open: boolean; waiting: number; onToggle(): void } | null;
}

export function PanelKeys({ chat, people }: PanelKeysProps) {
  return (
    <>
      <ControlButton
        icon="chat"
        text="Chat"
        label={chat.unread ? `Chat, ${chat.unread} unread` : 'Chat'}
        shortcut="C"
        badge={chat.unread}
        variant={chat.open ? 'open' : 'default'}
        expanded={chat.open}
        onClick={chat.onToggle}
      />
      {people && (
        <ControlButton
          icon="people"
          text="People"
          label={people.waiting > 0 ? `People, ${people.waiting} waiting to join` : 'People'}
          badge={people.waiting}
          variant={people.open ? 'open' : 'default'}
          expanded={people.open}
          onClick={people.onToggle}
        />
      )}
    </>
  );
}
