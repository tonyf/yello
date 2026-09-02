import { type ArgSchema, parseArgs } from "gunshi";
import { identityRequirement } from "@/lib/command-roots";
import { CliError } from "@/lib/json-output";

type CliCommandShape = {
	name?: string;
	args?: Record<string, ArgSchema>;
	subCommands?: Map<string, CliCommandShape> | Record<string, CliCommandShape>;
};

type ParsedToken = ReturnType<typeof parseArgs>[number];

export type GlobalIdentity = {
	argv: string[];
	as?: string;
};

function identityFlagAt(argv: string[], index: number): { consumed: number; value: string } | null {
	const arg = argv[index] ?? "";
	const inline = arg.startsWith("--as=") ? arg.slice("--as=".length) : undefined;
	if (arg !== "--as" && inline === undefined) return null;
	const value = inline ?? argv[index + 1];
	if (!value?.trim() || (inline === undefined && value.startsWith("-"))) {
		throw new CliError("--as requires an agent handle in the form owner/agent.", "invalid_arguments");
	}
	return { consumed: inline === undefined ? 2 : 1, value: value.trim() };
}

/**
 * Extract `--as <handle>` before gunshi resolves the command. gunshi derives
 * the command name from positional tokens before it knows any option schema,
 * so a global option ahead of the command name has to be lifted out here.
 */
export function extractGlobalIdentity(argv: string[]): GlobalIdentity {
	const remaining: string[] = [];
	let as: string | undefined;
	let terminated = false;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index] ?? "";
		if (terminated) {
			remaining.push(arg);
			continue;
		}
		if (arg === "--") {
			terminated = true;
			remaining.push(arg);
			continue;
		}
		const parsed = identityFlagAt(argv, index);
		if (!parsed) {
			remaining.push(arg);
			continue;
		}
		if (as !== undefined) throw new CliError("Provide --as at most once.", "invalid_arguments");
		as = parsed.value;
		index += parsed.consumed - 1;
	}
	return { argv: remaining, ...(as ? { as } : {}) };
}

const HELP_OR_VERSION = new Set(["--help", "-h", "--version", "-v"]);

/** Reject `--as` on commands that never act as an agent. Missing identities are reported by the command itself. */
export function assertIdentityCommand(argv: string[], as: string | undefined): void {
	if (!as) return;
	const path = argv.filter((arg) => !arg.startsWith("-")).slice(0, 2);
	if (argv.length === 0 || HELP_OR_VERSION.has(argv[0] ?? "")) return;
	if (identityRequirement(path) === "forbidden") {
		throw new CliError(`--as is not available for \`yello ${path.join(" ")}\`.`, "invalid_arguments");
	}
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
