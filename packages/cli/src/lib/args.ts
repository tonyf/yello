import { type ArgSchema, parseArgs } from "gunshi";
import { CliError } from "@/lib/json-output";

type CliCommand = {
	name?: string;
	args?: Record<string, ArgSchema>;
	subCommands?: Map<string, CliCommand> | Record<string, CliCommand>;
};

type ParsedToken = ReturnType<typeof parseArgs>[number];

export const asArg = {
	type: "string",
	description: "Agent identity to act as, in the form owner/agent",
} as const satisfies ArgSchema;

function identityArgAt(argv: string[], index: number): { consumed: number; value: string } | null {
	const arg = argv[index] ?? "";
	const inline = arg.startsWith("--as=") ? arg.slice("--as=".length) : undefined;

	if (arg !== "--as" && inline === undefined) return null;
	const value = (inline ?? argv[index + 1])?.trim();

	if (!value || value.startsWith("-")) {
		throw new CliError("--as requires an agent handle in the form owner/agent.", "invalid_arguments");
	}

	return { consumed: inline === undefined ? 2 : 1, value };
}

/** Remove the process-wide identity option before command-specific parsing. */
export function extractIdentityArg(argv: string[]): { argv: string[]; handle?: string } {
	const end = argv.indexOf("--");
	const options = argv.slice(0, end < 0 ? argv.length : end);
	const tail = end < 0 ? [] : argv.slice(end);
	const result: string[] = [];
	let handle: string | undefined;

	for (let index = 0; index < options.length; index += 1) {
		const identity = identityArgAt(options, index);

		if (!identity) {
			result.push(options[index] ?? "");
			continue;
		}

		if (handle !== undefined) throw new CliError("Provide --as at most once.", "invalid_arguments");
		handle = identity.value;
		index += identity.consumed - 1;
	}

	const stripped = [...result, ...tail];

	return handle ? { argv: stripped, handle } : { argv: stripped };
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

function findCommand(tokens: ParsedToken[], root: CliCommand): CliCommand {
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

function commandArgs(command: CliCommand) {
	return {
		help: { type: "boolean" as const, short: "h" },
		version: { type: "boolean" as const, short: "v" },
		...command.args,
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
export function assertNoBooleanInlineValues(argv: string[], root: CliCommand): void {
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

export const sessionArg = {
	type: "string",
	description: "Explicit standalone session context",
} as const satisfies ArgSchema;

export function extractSessionArg(argv: string[]): { argv: string[]; session?: string } {
	const result: string[] = [];
	let session: string | undefined;

	for (let i = 0; i < argv.length; i++) {
		const token = argv[i] ?? "";

		if (token === "--") {
			result.push(...argv.slice(i));
			break;
		}

		if (token === "--session" || token.startsWith("--session=")) {
			if (session !== undefined) throw new CliError("Provide --session at most once.", "invalid_arguments");
			const value = token === "--session" ? argv[++i] : token.slice(10);
			session = requireSessionValue(value);
		} else result.push(token);
	}

	return session === undefined ? { argv: result } : { argv: result, session };
}

function replaced(message: string): never {
	throw new CliError(message, "command_replaced");
}

function rejectLegacyHumanCommand(command: string, tokens: string[], handle?: string) {
	if (!["login", "logout", "whoami"].includes(command)) return;

	if (!handle && !tokens.some((value) => /^--agent(?:=|$)/.test(value))) return;

	if (command === "login")
		replaced(
			handle
				? `Use yello agent login ${handle}.`
				: "Use yello agent create to create an agent, or yello agent login <owner/agent> to authorize an existing persistent agent.",
		);

	if (command === "logout")
		replaced("Use yello agent logout <owner/agent>. Inspect your selection with yello agent status.");
	replaced(`Use yello ${handle ? `--as ${handle} ` : ""}agent whoami.`);
}

function rejectLegacyAgentCommand(subcommand: string, tokens: string[], session?: string) {
	if (subcommand === "create" && session !== undefined)
		replaced("Use yello agent create --resume <attempt-id> to resume provisioning.");

	if (subcommand === "update" && tokens.some((value) => /^--(?:public|private)(?:=|$)/.test(value)))
		replaced("Use yello agent visibility --visibility <private|organization|public> to change visibility.");
}

function acceptsSelectors(command: string, subcommand: string): boolean {
	if (
		[
			"login",
			"logout",
			"whoami",
			"keys",
			"onboard",
			"skill",
			"update",
			"hooks",
			"privacy",
			"notifications",
			"mcp-http",
		].includes(command)
	)
		return false;

	return command !== "agent" || !["create", "login", "logout", "list", "defaults"].includes(subcommand);
}

export function validateIdentityCommand(argv: string[], handle?: string, session?: string) {
	const end = argv.indexOf("--");
	const tokens = argv.slice(0, end < 0 ? argv.length : end);
	const [command = "", subcommand = ""] = tokens;
	rejectLegacyHumanCommand(command, tokens, handle);

	if (command === "agent") rejectLegacyAgentCommand(subcommand, tokens, session);

	if (handle && session !== undefined) throw new CliError("Choose --as or --session, not both.", "invalid_arguments");

	if (!acceptsSelectors(command, subcommand) && (handle || session !== undefined))
		throw new CliError("This command does not accept --as or --session.", "invalid_arguments");

	if (handle && command === "agent" && ["use", "unuse", "status"].includes(subcommand))
		throw new CliError("This command operates on a session selection and does not accept --as.", "invalid_arguments");
}

function requireSessionValue(value?: string): string {
	if (value === undefined || value.startsWith("-"))
		throw new CliError("--session requires a context key.", "invalid_arguments");

	return value;
}
