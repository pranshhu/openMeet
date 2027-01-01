export const DATA_MAP_URL = 'https://github.com/pranshhu/openMeet/blob/main/docs/privacy/data-map.md';

/** The link to the data map at the foot of a lobby. */
export function PrivacyLink({ className }: { className: string }) {
  return (
    <p className={className}>
      <a href={DATA_MAP_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
        Privacy
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    </p>
  );
}
