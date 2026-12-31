import { whoOf, type SummaryFile, type SyncReportData } from './sync-report';

export type TakeVerdict = 'checked' | 'saved' | 'attention' | 'failed';
/** What a take came to. `trouble`: the incomplete files, then one with `kind: null` for each thing that is missing and has no file. */
export interface TakeCheck { files: number; verdict: TakeVerdict; trouble: { who: string | null; own: boolean; kind: SummaryFile['kind'] | null; endedEarly: boolean }[] }
export interface TakeEntry extends TakeCheck { take: number; startedAt: number; durationMs: number; discarded: boolean; folder?: string }

/** Whose file it is. A guest without a name, or with one that shows nothing, has no `who` and is not `own`. */
export function ownerOf(data: SyncReportData, f: SummaryFile): { who: string | null; own: boolean; endedEarly: boolean } {
  const guest = data.guests?.find((g) => g.file === f.name || g.wavFile === f.name);
  // A shared screen is told by its file, which starts with the role: the host's has their name as its participant too.
  const hostScreen = f.kind === 'screen' && f.name.startsWith('host');
  const who = hostScreen ? null : whoOf(f.participant, '') || null;
  return {
    who,
    own: hostScreen || (!guest && !who && f.kind !== 'call' && f.kind !== 'screen'),
    endedEarly: guest?.endedEarly ?? false,
  };
}

export function takeCheck(data: SyncReportData, diskFull: boolean): TakeCheck {
  const { fileList, lost } = data;
  const trouble: TakeCheck['trouble'] = [
    ...fileList.filter((f) => f.verdict?.status === 'incomplete').map((f) => ({ ...ownerOf(data, f), kind: f.kind })),
    ...lost.map(() => ({ who: null, own: false, kind: null, endedEarly: false })),
  ];
  const checked = fileList.every((f) => f.verdict?.status === 'complete');
  return { files: fileList.length, verdict: trouble.length > 0 || diskFull ? 'attention' : checked ? 'checked' : 'saved', trouble };
}

export const firstName = (name: string): string => name.trim().split(/\s+/)[0]!;

const KIND: Record<SummaryFile['kind'], string> = {
  video: 'video',
  'audio-only': 'audio',
  audio: 'studio audio',
  screen: 'screen',
  call: 'call audio copy',
};

/** The status line, the title of the Take panel and the row in its list of takes. `added`: whose copies came later. */
export function takeWords(t: TakeCheck & { take: number }, added: readonly string[]): { line: string; title: string; row: string } {
  const saved = `Take ${t.take} saved`;
  const line = `Take ${t.take} needs attention`;
  if (t.verdict === 'checked') return { line: saved, title: `${saved} · every file checked`, row: 'checked' };
  if (t.verdict === 'saved') return { line: saved, title: saved, row: 'saved' };
  if (t.verdict === 'failed') return { line, title: `Take ${t.take} didn’t finish saving`, row: 'didn’t finish saving' };

  const files = t.trouble.filter((f) => f.kind);
  const [one] = files;
  if (!one) return { line, title: `${saved} · something is missing`, row: 'something is missing' };
  // Two files of guests without a name can be two people's.
  const together = files.length === 1 || ((one.own || one.who) && files.every((f) => f.own === one.own && f.who === one.who));
  const whose = one.own ? 'your own' : one.who ? `${one.who}’s` : 'a guest’s';
  const early = files.every((f) => f.endedEarly);
  const owner = one.own ? 'Your' : one.who ? `${firstName(one.who)}’s` : 'A guest’s';
  return {
    line,
    title: `${saved} · ${together ? `${whose} recording ${early ? 'stopped early' : 'is incomplete'}` : `${files.length} files are incomplete`}`,
    row: files.length > 1 ? `${files.length} files need attention` : `${owner} ${KIND[one.kind!]} ${one.endedEarly ? 'cut short' : 'incomplete'}`,
  };
}
