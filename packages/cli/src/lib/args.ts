import { type ArgSchema, parseArgs } from "gunshi";
import { CliError } from "@/lib/json-output";

type CliCommandShape = {
	name?: string;
	args?: Record<string, ArgSchema>;
	subCommands?: Map<string, CliCommandShape> | Record<string, CliCommandShape>;
};

type ParsedToken = ReturnType<typeof parseArgs>[number];

/** Declared on every command that can act as an agent; the value is read from the process-level handle. */
export const asArg = {
	type: "string",
	description: "Agent identity to act as, in the form owner/agent",
} as const satisfies ArgSchema;

export type GlobalIdentity = { argv: string[]; as?: string };

/** The handle named by `--as <handle>` or `--as=<handle>` at this position, and how many tokens it used. */
function identityFlagAt(argv: string[], index: number): { consumed: number; value: string } | null {
	const arg = argv[index] ?? "";
	const inline = arg.startsWith("--as=") ? arg.slice("--as=".length) : undefined;
	if (arg !== "--as" && inline === undefined) return null;
	const value = (inline ?? argv[index + 1])?.trim();
	if (!value || (inline === undefined && value.startsWith("-"))) {
		throw new CliError("--as requires an agent handle in the form owner/agent.", "invalid_arguments");
	}
	return { consumed: inline === undefined ? 2 : 1, value };
}

/**
 * Move `--as <handle>` behind the command tokens. gunshi derives the command
 * name from leading positionals before it knows any option schema, so the flag
 * cannot precede the command name; once relocated, gunshi validates it like any
 * declared option and rejects it on commands that never act as an agent.
 */
export function relocateIdentityFlag(argv: string[]): GlobalIdentity {
	const end = argv.indexOf("--");
	const head = end < 0 ? argv : argv.slice(0, end);
	const tail = end < 0 ? [] : argv.slice(end);
	const remaining: string[] = [];
	let as: string | undefined;
	for (let index = 0; index < head.length; index += 1) {
		const flag = identityFlagAt(head, index);
		if (!flag) {
			remaining.push(head[index] ?? "");
			continue;
		}
		if (as !== undefined) throw new CliError("Provide --as at most once.", "invalid_arguments");
		as = flag.value;
		index += flag.consumed - 1;
	}
	return as ? { argv: [...remaining, "--as", as, ...tail], as } : { argv };
}

export function hasFlagBeforeTerminator(argv: string[], flag: string): boolean {
	const end = argv.indexOf("--");
	return argv.slice(0, end < 0 ? argv.length : end).includes(`--${flag}`);
}

/** Gunshi reserves --version globally; rewrite the update command's value flag before parsing. */
export function normalizeUpdateVersionArg(argv: string[]): string[] {
	if (argv[0] !== "update") return argv;
	let terminated = false;
	return argv.map((arg, index) => {
		if (index === 0 || terminated) return arg;
		if (arg === "--") {
			terminated = true;
			return arg;
		}
		if (arg === "--version") return "--target-version";
		if (arg.startsWith("--version=")) return `--target-version=${arg.slice("--version=".length)}`;
		return arg;
	});
}

function findCommand(tokens: ParsedToken[], root: CliCommandShape): CliCommandShape {
	let command = root;
	for (const token of tokens) {
		if (token.kind !== "positional") return command;
		const name = token.value ?? "";
		const next = command.subCommands instanceof Map ? command.subCommands.get(name) : command.subCommands?.[name];
		if (!next) return command;
		command = next;
	}
	return command;
}

function commandArgs(command: CliCommandShape): Record<string, ArgSchema> {
	return {
		help: { type: "boolean", short: "h" },
		version: { type: "boolean", short: "v" },
		...(command.args ?? {}),
	};
}

function hasInlineValue(tokens: ParsedToken[], position: number): boolean {
	const token = tokens[position];
	if (token?.inlineValue === true) return true;
	const follower = tokens[position + 1];
	return (
		follower?.kind === "option" && !follower.name && follower.index === token?.index && follower.inlineValue === true
	);
}

function findArgKey(name: string, args: Record<string, ArgSchema>): string | undefined {
	if (args[name]) return name;
	const positiveName = name.startsWith("no-") ? name.slice(3) : undefined;
	if (positiveName && args[positiveName]?.negatable) return positiveName;
	return Object.keys(args).find((key) => args[key]?.short === name);
}

function inlineBooleanError(
	tokens: ParsedToken[],
	position: number,
	args: Record<string, ArgSchema>,
): CliError | undefined {
	const token = tokens[position];
	if (token?.kind !== "option" || !token.name || !hasInlineValue(tokens, position)) return undefined;
	const key = findArgKey(token.name, args);
	const schema = key ? args[key] : undefined;
	if (!key || schema?.type !== "boolean") return undefined;
	const forms = schema.negatable ? `--${key} or --no-${key}` : `--${key} or omit it`;
	return new CliError(
		`Optional argument '${token.rawName}' is a flag and does not take a value. Pass ${forms}.`,
		"invalid_arguments",
	);
}

/**
 * gunshi resolves a boolean from the flag name alone and discards any inline
 * value, so `--detach=false` silently means true. Reject inline values on
 * booleans before parsing rather than invert the caller's intent. The walk
 * consumes only leading positionals that name subcommands (mirroring gunshi's
 * own resolution) and fails open when it cannot identify the target arg —
 * gunshi's strict mode still owns unknown flags.
 */
export function assertNoBooleanInlineValues(argv: string[], root: CliCommandShape): void {
	const tokens = parseArgs(argv);
	const args = commandArgs(findCommand(tokens, root));

	for (const [position, token] of tokens.entries()) {
		if (token.kind === "option-terminator") return;
		const error = inlineBooleanError(tokens, position, args);
		if (error) throw error;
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
