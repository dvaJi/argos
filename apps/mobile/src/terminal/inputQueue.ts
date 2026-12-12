// Keystrokes go to the daemon over HTTP, one request per send. Requests can finish out of
// order, so only one is in flight at a time; keys typed meanwhile go together in the next.

export class InputQueue {
  private pending = "";
  private sending = false;

  constructor(
    private readonly send: (data: string) => Promise<void>,
    private readonly onError: (error: unknown) => void,
  ) {}

  write(data: string): void {
    if (!data) {
      return;
    }
    this.pending += data;
    void this.flush();
  }

  /** Drops keys not yet sent (the shell went away). */
  clear(): void {
    this.pending = "";
  }

  private async flush(): Promise<void> {
    if (this.sending) {
      return;
    }
    this.sending = true;
    try {
      while (this.pending) {
        const data = this.pending;
        this.pending = "";
        try {
          await this.send(data);
        } catch (error) {
          // Keys typed after a failure would arrive without the lost ones: drop them too.
          this.pending = "";
          this.onError(error);
        }
      }
    } finally {
      this.sending = false;
    }
  }
}
