import type { ReactNode } from 'react';
import { Icon, type IconName } from '@/components/Icon';

export type CalloutKind = 'info' | 'warn' | 'danger' | 'ok';

const LOOK: Record<CalloutKind, { box: string; icon: IconName; tint: string }> = {
  info: { box: 'border-hairline bg-control', icon: 'info', tint: 'text-fg-2' },
  warn: { box: 'border-warn-line bg-warn-tint', icon: 'warning', tint: 'text-warn' },
  danger: { box: 'border-rec-line bg-rec-tint', icon: 'error', tint: 'text-rec' },
  ok: { box: 'border-ok-line bg-ok-tint', icon: 'check_circle', tint: 'text-ok' },
};

/** A boxed note with an icon, a title, its text and up to two actions. It has no live role: a caller that shows it later says it. */
export function Callout({
  kind,
  title,
  children,
  actions,
}: {
  kind: CalloutKind;
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}): ReactNode {
  const look = LOOK[kind];
  return (
    // Below 20rem, a phone with large text, the icon goes above: beside it the words have no space.
    <div className={`flex w-full items-start gap-3 rounded-2xl border p-4 text-left max-[20rem]:flex-col max-[20rem]:p-2 ${look.box}`}>
      <Icon name={look.icon} size={24} className={`shrink-0 ${look.tint}`} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-base/6 font-semibold wrap-anywhere text-fg">{title}</p>
        {children && <div className="text-base/6 text-fg-2">{children}</div>}
        {actions && <div className="mt-3 flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
  );
}
