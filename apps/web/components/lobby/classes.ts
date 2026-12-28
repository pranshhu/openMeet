export const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b57d0]';
export const primaryBtn = `rounded-full bg-[#0b57d0] px-6 py-3 text-[15px] font-medium text-white shadow-sm transition-colors enabled:hover:bg-[#0842a0] disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

// The selects drop their native outline, so the box around each shows focus.
export const picker =
  'flex min-w-0 items-center gap-2 rounded-lg border border-[#dadce0] px-3 py-2 text-base text-[#5f6368] focus-within:border-[#0b57d0] focus-within:ring-1 focus-within:ring-[#0b57d0] sm:text-sm';
export const select =
  'w-full min-w-0 bg-transparent text-[#202124] outline-none disabled:cursor-not-allowed disabled:opacity-50';

export const textInput =
  'w-full rounded-lg border border-[#dadce0] px-4 py-3 text-base outline-none focus:border-[#0b57d0] focus:ring-1 focus:ring-[#0b57d0]';
