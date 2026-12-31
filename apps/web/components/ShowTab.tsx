'use client';

import type { ReactNode } from 'react';
import { Segmented } from './ui/Segmented';

export type ShowTool = 'prompter' | 'rundown' | 'sounds' | 'volume';

/** The tools a show is run with, one at a time. A choice of one is none, so it is not drawn. */
export function ShowTab({
  tools,
  tool,
  onTool,
}: {
  tools: readonly { value: ShowTool; label: string; panel: ReactNode }[];
  tool: ShowTool;
  onTool: (tool: ShowTool) => void;
}): ReactNode {
  return (
    <div className="flex min-h-full flex-col">
      {tools.length > 1 && (
        <div className="px-4 pt-4 max-sm:[&_label]:min-h-[44px]">
          <Segmented label="Show tools" options={tools} value={tool} onChange={(value) => onTool(value as ShowTool)} />
        </div>
      )}
      {tools.find((t) => t.value === tool)?.panel}
    </div>
  );
}
