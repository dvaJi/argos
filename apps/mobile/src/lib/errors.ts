/** A failed server call: `code` is the daemon's error code or a client one (`request_timeout`, …). */
export class ArgosError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
