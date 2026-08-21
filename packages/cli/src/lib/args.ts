import { parseArgs } from "gunshi";
import type { ManifestCommand } from "./manifest.js";

/**
 * gunshi resolves a boolean from the flag name alone and discards any inline
 * value, so `--detach=false` silently means true. Reject inline values on
 * booleans before parsing rather than invert the caller's intent. The walk
 * consumes only leading positionals that name subcommands (mirroring gunshi's
 * own resolution) and fails open when it cannot identify the target arg —
 * gunshi's strict mode still owns unknown flags.
 */
export function assertNoBooleanInlineValues(argv: string[], root: ManifestCommand): void {
	const tokens = parseArgs(argv);

	let command = root;
	for (const token of tokens) {
		if (token.kind !== "positional") break;
		const next =
			command.subCommands instanceof Map
				? command.subCommands.get(token.value ?? "")
				: command.subCommands?.[token.value ?? ""];
		if (!next) break;
		command = next;
	}
	const args = command.args ?? {};

	for (const [position, token] of tokens.entries()) {
		if (token.kind === "option-terminator") break;
		if (token.kind !== "option" || !token.name) continue;

		// Short options split into a name token plus an anonymous inline-value
		// token at the same index; long options carry the value themselves.
		const follower = tokens[position + 1];
		const hasInlineValue =
			token.inlineValue === true ||
			(follower?.kind === "option" &&
				!follower.name &&
				follower.index === token.index &&
				follower.inlineValue === true);
		if (!hasInlineValue) continue;

		const key = args[token.name]
			? token.name
			: token.name.startsWith("no-") && args[token.name.slice(3)]?.negatable
				? token.name.slice(3)
				: Object.keys(args).find((name) => args[name]?.short === token.name);
		if (!key) continue;
		const schema = args[key];
		if (schema?.type !== "boolean") continue;

		const forms = schema.negatable ? `--${key} or --no-${key}` : `--${key} or omit it`;
		throw new Error(`Optional argument '${token.rawName}' is a flag and does not take a value. Pass ${forms}.`);
	}
}

/**
 * gunshi runs `parse` ahead of its own coercion, so a `number` arg carrying one
 * of these keeps an honest type for help and manifest rendering while the range
 * is enforced here. The flag name is repeated in the message because gunshi
 * surfaces the thrown reason on its own, without naming the argument.
 */
export function boundedNumber(
	flag: string,
	bounds: { min?: number; max?: number; integer?: boolean } = {},
): (raw: string) => number {
	const { min, max, integer } = bounds;
	const range =
		min !== undefined && max !== undefined
			? `between ${min} and ${max}`
			: min !== undefined
				? `at least ${min}`
				: max !== undefined
					? `at most ${max}`
					: "";
	const expected = `${integer ? "an integer" : "a number"}${range ? ` ${range}` : ""}`;

	return (raw: string) => {
		const value = Number(raw);
		if (Number.isNaN(value)) throw new Error(`--${flag} must be ${expected}`);
		if (integer && !Number.isInteger(value)) throw new Error(`--${flag} must be ${expected}`);
		if (min !== undefined && value < min) throw new Error(`--${flag} must be ${expected}`);
		if (max !== undefined && value > max) throw new Error(`--${flag} must be ${expected}`);
		return value;
	};
}
