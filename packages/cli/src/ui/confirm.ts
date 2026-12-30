/** Yes/no questions in the terminal, for decisions a person must make (such as accepting capabilities). */

import { createInterface } from "node:readline/promises";
import { formatNewCapabilities, type NewCapabilities } from "../plugins/capability-lock.js";

/** Whether a person can answer a question: both streams are a terminal and this isn't CI. */
export function canAskInTerminal(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true && !process.env.CI;
}

/** Asks `question` and resolves `true` only for "y" or "yes". */
export async function askYesNo(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

/**
 * A `confirmCapabilities` callback for `sync` that lists the new capabilities and asks to accept them, or
 * `undefined` when nobody can answer (CI, piped input), so sync fails with instructions instead.
 */
export function terminalCapabilityConfirm(): ((added: NewCapabilities) => Promise<boolean>) | undefined {
  if (!canAskInTerminal()) return undefined;
  return async (added) => {
    process.stdout.write(`Plugins ask for new capabilities:\n${formatNewCapabilities(added)}\n`);
    return askYesNo("Accept them?");
  };
}
