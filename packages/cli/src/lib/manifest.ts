import type { ArgSchema } from "gunshi";

/**
 * The shape the manifest walks. gunshi's own `Command` type is generic over the
 * args of a single command, which makes a heterogeneous tree of them unusable
 * as one type; the manifest only ever reads names, descriptions, and schemas.
 */
export type ManifestCommand = {
	name?: string;
	description?: string;
	args?: Record<string, ArgSchema>;
	examples?: unknown;
	subCommands?: Record<string, ManifestCommand> | Map<string, ManifestCommand>;
};

type ManifestCli = { name: string; description: string; commands: Record<string, ManifestCommand> };

/** Compact command index for `--llms`: one markdown table over the whole surface. */
export function renderManifestIndex(cli: ManifestCli): string {
	const rows = walk(cli.name, cli.commands).map(
		({ path, command }) => `| \`${signature(path, command)}\` | ${command.description ?? ""} |`,
	);

	return [
		`# ${cli.name}`,
		"",
		cli.description,
		"",
		"| Command | Description |",
		"|---------|-------------|",
		...rows,
		"",
		`Run \`${cli.name} --llms-full\` for every flag. Run \`${cli.name} <command> --help\` for one command.`,
		"",
	].join("\n");
}

/** Full manifest for `--llms-full`: every command with its arguments and flags. */
export function renderManifestFull(cli: ManifestCli): string {
	const sections = walk(cli.name, cli.commands).map(({ path, command }) => renderCommand(path, command));
	return [`# ${cli.name}`, "", cli.description, "", ...sections].join("\n");
}

/** gunshi accepts either shape for `subCommands`; the manifest reads both the same way. */
function subCommandEntries(commands: NonNullable<ManifestCommand["subCommands"]>): Array<[string, ManifestCommand]> {
	return commands instanceof Map ? [...commands] : Object.entries(commands);
}

/** Depth-first over the tree; group nodes are listed too, ahead of their subcommands. */
function walk(
	prefix: string,
	commands: NonNullable<ManifestCommand["subCommands"]>,
): Array<{ path: string; command: ManifestCommand }> {
	const entries: Array<{ path: string; command: ManifestCommand }> = [];
	for (const [name, command] of subCommandEntries(commands)) {
		const path = `${prefix} ${name}`;
		entries.push({ path, command });
		if (command.subCommands) entries.push(...walk(path, command.subCommands));
	}
	return entries;
}

function signature(path: string, command: ManifestCommand): string {
	const positionals = Object.entries(command.args ?? {}).filter(([, schema]) => schema.type === "positional");
	const parts = [path, ...positionals.map(([name, schema]) => (schema.required ? `<${name}>` : `[${name}]`))];
	if (Object.keys(command.args ?? {}).length > positionals.length) parts.push("[options]");
	return parts.join(" ");
}

function renderCommand(path: string, command: ManifestCommand): string {
	const args = Object.entries(command.args ?? {});
	const positionals = args.filter(([, schema]) => schema.type === "positional");
	const flags = args.filter(([, schema]) => schema.type !== "positional");
	const parts = [`## ${path}`, "", command.description ?? ""];

	if (positionals.length > 0) {
		parts.push(
			"",
			"### Arguments",
			"",
			"| Argument | Required | Description |",
			"|----------|----------|-------------|",
			...positionals.map(
				([name, schema]) =>
					`| \`${schema.multiple ? `${name}...` : name}\` | ${schema.required ? "yes" : "no"} | ${schema.description ?? ""} |`,
			),
		);
	}

	if (flags.length > 0) {
		parts.push(
			"",
			"### Options",
			"",
			"| Flag | Type | Default | Description |",
			"|------|------|---------|-------------|",
			...flags.map(([name, schema]) => {
				const flag = [
					`--${name}`,
					schema.type === "boolean" && schema.negatable ? `--no-${name}` : "",
					schema.short ? `-${schema.short}` : "",
				]
					.filter(Boolean)
					.join(", ");
				const type = schema.type === "enum" ? (schema.choices ?? []).join("\\|") : schema.type;
				const fallback = schema.default === undefined ? "" : `\`${schema.default}\``;
				const required = schema.required ? " (required)" : "";
				return `| \`${flag}\` | \`${schema.multiple ? `${type}[]` : type}\` | ${fallback} | ${schema.description ?? ""}${required} |`;
			}),
		);
	}

	// Fetcher-style examples need a command context to render; the manifest only prints plain strings.
	if (typeof command.examples === "string") {
		parts.push("", "### Examples", "", "```sh", command.examples, "```");
	}

	if (command.subCommands) {
		parts.push(
			"",
			"### Subcommands",
			"",
			"| Command | Description |",
			"|---------|-------------|",
			...subCommandEntries(command.subCommands).map(
				([name, sub]) => `| \`${path} ${name}\` | ${sub.description ?? ""} |`,
			),
		);
	}

	parts.push("");
	return parts.join("\n");
}
