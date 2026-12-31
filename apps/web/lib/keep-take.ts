/** What a guest who is being recorded reads while the host is gone. */
export const HOST_GONE_STILL_RECORDING =
  'The host is no longer connected. This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.';

/** True only while the take runs. Matched from the start: a later part can be a guest's name. */
export const asksToKeepTake = (text: string | null | undefined): boolean =>
  (text ?? '').startsWith(HOST_GONE_STILL_RECORDING) ||
  /^(The other person disconnected|The connection to the room ended|The host removed you from this call)\. Press /.test(text ?? '');
