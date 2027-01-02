/** Where this version's source code is. If you change openMeet, the AGPL wants your own address here. */
export const REPO = 'https://github.com/pranshhu/openMeet';
export const DATA_MAP_URL = `${REPO}/blob/main/docs/privacy/data-map.md`;

/** The links to the data map and to the source code at the foot of a lobby. */
export function PrivacyLink({ className }: { className: string }) {
  return (
    <p className={className}>
      <a href={DATA_MAP_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
        Privacy
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      <span aria-hidden="true"> · </span>
      <a href={REPO} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
        Source
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </p>
  );
}
