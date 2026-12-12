// Whether the page passes xterm's data on to the shell. Replayed output can hold old terminal
// queries (like ESC[6n); xterm answers them through `onData`, and the shell must not get
// those answers as fresh keys. xterm parses writes later, so the gate opens only after
// everything written before the request has been parsed.

/** The part of xterm's Terminal the gate needs. */
type Writer = { write(data: string, callback: () => void): void };

export class InputGate {
  private open = false;
  /** Each request gets a number; a pending opening is ignored once a newer one came. */
  private request = 0;

  constructor(
    private readonly writer: Writer,
    private readonly onChange: (open: boolean) => void,
  ) {}

  get isOpen(): boolean {
    return this.open;
  }

  /** Closes at once; opens once the output written so far is parsed. */
  set(open: boolean): void {
    this.request += 1;
    const mine = this.request;
    if (!open) {
      this.apply(false);
      return;
    }
    this.writer.write("", () => {
      if (mine === this.request) {
        this.apply(true);
      }
    });
  }

  private apply(open: boolean): void {
    this.open = open;
    this.onChange(open);
  }
}
