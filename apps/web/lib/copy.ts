/**
 * Writes `text` to the clipboard. True once the browser has taken it; false when it did not:
 * a refusal, a permission left denied, or no `navigator.clipboard` at all (a plain-http
 * self-host). Never throws.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    // Written before the first await, inside the click: Safari drops the user gesture after one.
    // No clipboard throws on this line, so it is a false like any refusal.
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
