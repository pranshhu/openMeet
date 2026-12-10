import { DeskPage } from '@/components/ui/DeskPage';

// The static export turns this into out/404.html, which Pages serves for any unknown path.
export default function NotFound() {
  return (
    <DeskPage>
      <div className="flex w-full max-w-120 flex-col items-center gap-6">
        <div className="flex flex-col gap-3 text-center">
          <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
            This page doesn’t exist
          </h1>
          <p className="text-fg-2">Check the address, or start a new room.</p>
        </div>
        <a
          href="/"
          className="inline-flex min-h-12 items-center justify-center rounded-lg border border-transparent bg-primary px-6 text-base/6 font-semibold text-primary-fg hover:bg-primary-hover"
        >
          Go to openMeet
        </a>
      </div>
    </DeskPage>
  );
}
