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
        text="Chat"
        label={chat.unread ? `Chat, ${chat.unread} unread` : 'Chat'}
        shortcut="C"
        badge={chat.unread}
        variant={chat.open ? 'open' : 'default'}
        onClick={chat.onToggle}
      />
      {people && (
        <ControlButton
          icon="people"
          text="People"
          label={
            people.open
              ? 'People, hide'
              : people.waiting > 0
                ? `People, ${people.waiting} waiting to join`
                : 'People'
          }
          badge={people.waiting}
          variant={people.open ? 'open' : 'default'}
          onClick={people.onToggle}
        />
      )}
      {summary && (
        <ControlButton
          icon="folder"
          text="Summary"
          label={summary.open ? 'Summary, hide session summary' : 'Summary, show session summary'}
          variant={summary.open ? 'open' : 'default'}
          onClick={summary.onToggle}
        />
      )}
    </>
  );
}
