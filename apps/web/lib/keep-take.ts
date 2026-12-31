/** What a Present-only device that records nothing reads when it is left alone in a take. */
export const HOST_GONE = 'The host is no longer connected.';

/** What a guest who is being recorded reads while the host is gone. */
export const HOST_GONE_STILL_RECORDING =
  HOST_GONE +
  ' This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.';

/** True only while the take runs. Matched from the start: a later part can be a guest's name. */
export const asksToKeepTake = (text: string | null | undefined): boolean =>
  (text ?? '').startsWith(HOST_GONE_STILL_RECORDING) ||
  /^(The other person disconnected|The connection to the room ended|The host removed you from this call)\. Press /.test(text ?? '');
