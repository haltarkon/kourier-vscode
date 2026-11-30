// SPDX-License-Identifier: AGPL-3.0-only
// The test hooks of the extension (hidden runs only). ONE gate, `KOURIER_TEST_HOOKS=1`: only under
// it is any hook variable read. Every `KOURIER_*` variable of the extension goes through
// `testHook` (a test greps the sources for a read anywhere else).

/** The variable that opens the gate (`scripts/run-hidden.sh` sets it). */
export const GATE = "KOURIER_TEST_HOOKS";

/** The hook variables: what each does is in the README ("Test hooks"). */
export const HOOKS = [
  "KOURIER_OPEN_LOG",
  "KOURIER_TEST_SAVE_AS",
  "KOURIER_CODICON_PATH",
  "KOURIER_TEST_REATTACH_DELAY_MS",
  "KOURIER_TEST_HANDOFF_MS",
  "KOURIER_TEST_PAGE_HOLD_MS",
  "KOURIER_TEST_PAGE_HOLD_KINDS",
  "KOURIER_TEST_OPEN_DIALOG",
] as const;

export type Hook = (typeof HOOKS)[number];

/** Whether the gate is open. */
export function testHooksOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[GATE] === "1";
}

/** The value of a hook variable; `undefined` unless the gate is open and the variable is set. */
export function testHook(name: Hook, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!testHooksOn(env)) return undefined;
  return env[name] || undefined;
}
