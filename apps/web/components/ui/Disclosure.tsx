import type { ReactNode } from 'react';
import { Icon } from '@/components/Icon';

// No open prop: the browser owns <details> state so re-renders never close an open row.
export function Disclosure({
  title,
  summary,
  flat,
  children,
}: {
  title: string;
  summary?: string | undefined;
  flat?: boolean | undefined;
  children: ReactNode;
}): ReactNode {
  return (
    <details
      className={
        flat
          ? 'group w-full border-t border-hairline'
          : 'group w-full rounded-2xl border border-hairline bg-surface'
      }
    >
      <summary
        className={`flex cursor-pointer list-none items-center justify-between gap-3 focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden ${
          flat ? 'min-h-11 py-2' : 'min-h-16 rounded-2xl px-4 py-3'
        }`}
      >
        <span className="flex min-w-0 flex-1 flex-col text-left">
          <span className="text-sm/5 font-semibold text-fg">{title}</span>
          {summary && <span className="text-sm/5 text-fg-2">{summary}</span>}
        </span>
        <Icon name="expand_more" size={20} className="shrink-0 text-fg-2 group-open:rotate-180" />
      </summary>
      <div className={flat ? 'flex flex-col gap-3 pb-2' : 'flex flex-col gap-4 px-4 pt-1 pb-4'}>{children}</div>
    </details>
  );
}
