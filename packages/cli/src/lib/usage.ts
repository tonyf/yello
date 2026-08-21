import type { ArgSchema } from "gunshi";
import { bold, dim } from "./format.js";
import type { ManifestCommand } from "./manifest.js";

/**
 * The slice of gunshi's CommandContext the help renderer reads. Structural so
 * tests can fake it; the real context is assignable. `env.subCommands` is the
 * top-level command map, which together with `commandPath` reaches every node
 * without touching gunshi's renderer plugin internals.
 */
export type HelpContext = {
	name?: string;
	description?: string;
	commandPath: string[];
	args: Record<string, ArgSchema>;
	env: {
		name?: string;
		version?: string;
		subCommands?: Map<string, ManifestCommand> | Record<string, ManifestCommand> | undefined;
	};
};

/** Display clusters for the root command list; anything unlisted lands in a trailing cluster. */
const ROOT_CLUSTERS = [
	["login", "logout", "whoami"],
	["agents", "orgs"],
	["contacts", "contact-requests", "chats"],
	["gateway", "skill"],
];

const COMMON_FLAGS = new Set(["help", "version"]);
const INDENT = "  ";
const GUTTER = 2;

export function renderHelp(ctx: HelpContext): string {
	const bin = ctx.env.name ?? "yello";
	const node = resolveNode(ctx);
	const path = [bin, ...ctx.commandPath].join(" ");
	const sections: string[][] = [];

	if (ctx.commandPath.length === 0) {
		sections.push([`${bold(bin)} ${dim(`v${ctx.env.version ?? ""}`)}`.trimEnd()]);
	} else if (node.description) {
		sections.push([node.description]);
	}

	// gunshi injects the entry command into the top-level map; it is not a subcommand.
	const children = (node.subCommands ? subEntries(node.subCommands) : []).filter(([name]) => name !== bin);
	if (children.length > 0) {
		sections.push([bold("Usage:"), `${INDENT}${path} <command> [args] [flags]`]);
		sections.push(commandsSection(ctx, children));
		if (ctx.commandPath.length === 0) sections.push(flagsSection(ctx.args));
	} else {
		const positionals = positionalEntries(ctx.args);
		const usage = [path, ...positionals.map(([name, schema]) => positionalHint(name, schema)), "[flags]"];
		sections.push([bold("Usage:"), `${INDENT}${usage.join(" ")}`]);
		if (positionals.length > 0) {
			sections.push(
				table(
					bold("Arguments:"),
					positionals.map(([name, schema]) => [name, schema.description ?? ""]),
				),
			);
		}
		sections.push(flagsSection(ctx.args));
	}

	const examples = typeof node.examples === "string" ? node.examples : undefined;
	if (examples) {
		sections.push([bold("Examples:"), ...examples.split("\n").map((line) => `${INDENT}${line}`)]);
	}

	if (children.length > 0) {
		const footer = [`Run \`${path} <command> --help\` for command-specific flags and examples.`];
		if (ctx.commandPath.length === 0) footer.push(`Run \`${bin} --llms\` for a machine-readable command index.`);
		sections.push(footer);
	}

	return sections.map((lines) => lines.join("\n")).join("\n\n");
}

function commandsSection(ctx: HelpContext, children: Array<[string, ManifestCommand]>): string[] {
	const rows = children.map(([name, child]): [string, string] => {
		const hints = positionalEntries(child.args ?? {}).map(([key, schema]) => positionalHint(key, schema));
		return [[name, ...hints].join(" "), child.description ?? ""];
	});

	if (ctx.commandPath.length > 0) return table(bold("Commands:"), rows);

	const byName = new Map(rows.map((row) => [row[0].split(" ")[0] as string, row]));
	const clustered = ROOT_CLUSTERS.map((cluster) =>
		cluster.flatMap((name) => {
			const row = byName.get(name);
			if (row) byName.delete(name);
			return row ? [row] : [];
		}),
	).filter((cluster) => cluster.length > 0);
	if (byName.size > 0) clustered.push([...byName.values()]);

	const width = Math.max(...rows.map(([label]) => label.length));
	const lines = clustered.map((cluster) =>
		cluster.map(([label, desc]) => `${INDENT}${label.padEnd(width + GUTTER)}${desc}`.trimEnd()).join("\n"),
	);
	return [bold("Commands:"), lines.join("\n\n")];
}

function flagsSection(args: Record<string, ArgSchema>): string[] {
	const declared = Object.entries(args).filter(
		([name, schema]) => schema.type !== "positional" && !schema.hidden && !COMMON_FLAGS.has(name),
	);
	const common = Object.entries(args).filter(([name, schema]) => COMMON_FLAGS.has(name) && !schema.hidden);
	return table(
		bold("Flags:"),
		[...declared, ...common].map(([name, schema]) => [flagLabel(name, schema), flagDescription(schema)]),
	);
}

function flagLabel(name: string, schema: ArgSchema): string {
	const long = schema.type === "boolean" && schema.negatable ? `--[no-]${name}` : `--${name}`;
	const flag = schema.short ? `-${schema.short}, ${long}` : long;
	if (schema.type === "enum") return `${flag} <${(schema.choices ?? []).join("|")}>`;
	if (schema.type === "string") return `${flag} <${name}>`;
	if (schema.type === "number") return `${flag} <n>`;
	return flag;
}

function flagDescription(schema: ArgSchema): string {
	// Off is what a flag means when omitted; only non-false defaults are worth a note.
	const noteworthy = schema.default !== undefined && !(schema.type === "boolean" && schema.default === false);
	const suffix = noteworthy ? ` (default: ${String(schema.default)})` : "";
	return `${schema.description ?? ""}${suffix}`.trim();
}

function table(header: string, rows: Array<[string, string]>): string[] {
	if (rows.length === 0) return [header];
	const width = Math.max(...rows.map(([label]) => label.length));
	return [header, ...rows.map(([label, desc]) => `${INDENT}${label.padEnd(width + GUTTER)}${desc}`.trimEnd())];
}

function positionalHint(name: string, schema: ArgSchema): string {
	return schema.multiple ? `<${name}...>` : `<${name}>`;
}

function positionalEntries(args: Record<string, ArgSchema>): Array<[string, ArgSchema]> {
	return Object.entries(args).filter(([, schema]) => schema.type === "positional" && !schema.hidden);
}

function subEntries(commands: NonNullable<ManifestCommand["subCommands"]>): Array<[string, ManifestCommand]> {
	return commands instanceof Map ? [...commands] : Object.entries(commands);
}

function resolveNode(ctx: HelpContext): ManifestCommand {
	// Root examples live on the injected entry command, keyed by the binary name.
	const entry = ctx.env.subCommands ? new Map(subEntries(ctx.env.subCommands)).get(ctx.env.name ?? "") : undefined;
	let node: ManifestCommand = {
		name: ctx.env.name,
		description: ctx.description,
		examples: entry?.examples,
		subCommands: ctx.env.subCommands,
	};
	for (const segment of ctx.commandPath) {
		const child = node.subCommands ? new Map(subEntries(node.subCommands)).get(segment) : undefined;
		if (!child) return { name: ctx.name, description: ctx.description, args: ctx.args };
		node = child;
	}
	return node;
}
