import { cli } from "gunshi";
import { assertNoBooleanInlineValues } from "../lib/args.js";
import type { ManifestCommand } from "../lib/manifest.js";
import { renderHelp } from "../lib/usage.js";

/**
 * Run a command the way the binary does. Tests drive real argv through gunshi's
 * parser rather than calling `run` with a hand-built context, so a wrong `type`,
 * a missing default, or a positional that never got declared fails the test
 * instead of passing on a context the CLI would never produce.
 *
 * The options mirror `src/index.ts`; a divergence here would let tests agree
 * with each other while disagreeing with `yello`.
 */
export async function runCommand(command: unknown, argv: string[]): Promise<void> {
	assertNoBooleanInlineValues(argv, command as ManifestCommand);
	await cli(argv, command as never, {
		name: "yello",
		strict: true,
		renderUsage: async (ctx) => renderHelp(ctx),
		renderHeader: null,
		renderValidationErrors: null,
	});
}
