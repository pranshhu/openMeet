'use client';

import { ControlButton } from '../ControlButton';

export interface PanelKeysProps {
  chat: { open: boolean; unread: number; onToggle(): void };
  people: { open: boolean; waiting: number; onToggle(): void } | null;
  summary: { open: boolean; onToggle(): void } | null;
}

export function PanelKeys({ chat, people, summary }: PanelKeysProps) {
  return (
    <>
      <ControlButton
        icon="chat"
        label={chat.unread ? `Chat, ${chat.unread} unread` : 'Chat'}
        shortcut="C"
        badge={chat.unread > 0}
        variant={chat.open ? 'active' : 'default'}
        onClick={chat.onToggle}
      />
      {people && (
        <ControlButton
          icon="people"
          label={
            people.open
              ? 'Hide people'
              : people.waiting > 0
                ? `People, ${people.waiting} waiting to join`
                : 'People'
          }
          badge={people.waiting > 0}
          variant={people.open ? 'active' : 'default'}
          onClick={people.onToggle}
        />
      )}
      {summary && (
        <ControlButton
          icon="folder"
          text="Summary"
          label={summary.open ? 'Hide session summary' : 'Show session summary'}
          variant={summary.open ? 'active' : 'default'}
          onClick={summary.onToggle}
        />
      )}
    </>
  );
}
