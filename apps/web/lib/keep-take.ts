/** The page's own sentences that ask to press End & save. Matched from the start: a later part can be a guest's name. */
export const asksToKeepTake = (text: string | null | undefined): boolean =>
  /^(The other person disconnected|The connection to the room ended|The host removed you from this call)\. Press /.test(text ?? '');
