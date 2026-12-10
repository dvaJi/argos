import { homedir, hostname } from "node:os";
import { redactText as redactDiagnostics } from "@argos/shared/lib/redactDiagnostics";
import type { RedactOptions } from "@argos/shared/lib/redactDiagnostics";

export function redactText(input: string, options: RedactOptions = {}): string {
  return redactDiagnostics(input, {
    homeDir: options.homeDir ?? homedir(),
    machineName: options.machineName ?? hostname(),
  });
}
