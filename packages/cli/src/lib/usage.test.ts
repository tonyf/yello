import { describe, expect, test } from "bun:test";
import type { HelpContext } from "@/lib/usage";
import { renderHelp } from "@/lib/usage";

const commonArgs = {
	help: { type: "boolean", short: "h", description: "Display this help message" },
	version: { type: "boolean", short: "v", description: "Display this version" },
} as const;

const subCommands = new Map<string, object>([
	["yello", { name: "yello", description: "Yello command-line interface", examples: "$ yello login" }],
	["login", { name: "login", description: "Sign in via device authorization" }],
	[
		"whoami",
		{
			name: "whoami",
			description: "Show current session info",
			examples: "$ yello whoami\n$ yello --session <key> whoami --agent",
		},
	],
	[
		"chats",
		{
			name: "chats",
			description: "Manage chats",
			subCommands: {
				send: {
					name: "send",
					description: "Send a message",
					examples: '$ yello --session <key> chats send <chat> "Hello"',
					args: {
						chat: { type: "positional", description: "Chat ID" },
						message: { type: "positional", description: "Message" },
					},
				},
			},
		},
	],
	[
		"orgs",
		{
			name: "orgs",
			description: "Manage organizations",
			subCommands: {
				list: { name: "list", description: "List organizations in your scopes" },
				use: {
					name: "use",
					description: "Set this session's active organization",
					examples: "$ yello orgs use acme",
					args: {
						organization: { type: "positional", description: "Organization slug" },
					},
				},
			},
		},
	],
]);

function context(overrides: Partial<HelpContext>): HelpContext {
	return {
		commandPath: [],
		args: { ...commonArgs },
		env: { name: "yello", version: "9.9.9", subCommands: subCommands as HelpContext["env"]["subCommands"] },
		...overrides,
	};
}

describe("renderHelp", () => {
	test("root help hides the injected entry and shows examples", () => {
		const help = renderHelp(context({}));

		expect(help).toContain("yello");
		expect(help).toContain("v9.9.9");
		expect(help).toContain("login");
		expect(help).not.toContain("Yello command-line interface");
		expect(help).toContain("$ yello login");
		expect(help).not.toContain("--llms");
		expect(help).toContain("-h, --help");
	});

	test("group help lists subcommands with positional hints and no llms footer", () => {
		const help = renderHelp(context({ name: "orgs", description: "Manage organizations", commandPath: ["orgs"] }));

		expect(help).toContain("Manage organizations");
		expect(help).toContain("yello orgs <command> [args] [flags]");
		expect(help).toContain("use <organization>");
		expect(help).toContain("List organizations in your scopes");
		expect(help).not.toContain("--llms");
	});

	test("leaf help renders arguments, flag labels, and the node's examples", () => {
		const help = renderHelp(
			context({
				name: "use",
				description: "Set this session's active organization",
				commandPath: ["orgs", "use"],
				args: {
					organization: { type: "positional", description: "Organization slug" },
					personal: { type: "boolean", description: "Switch back to the personal scope" },
					mode: { type: "enum", choices: ["a", "b"], description: "Pick one" },
					count: { type: "number", short: "c", default: 2, description: "How many" },
					quiet: { type: "boolean", default: false, description: "Say less" },
					enabled: { type: "boolean", negatable: true, default: true, description: "Toggle" },
					...commonArgs,
				},
			}),
		);

		expect(help).toContain("yello orgs use <organization> [flags]");
		expect(help).toContain("organization  Organization slug");
		expect(help).toContain("--mode <a|b>");
		expect(help).toContain("-c, --count <n>");
		expect(help).toContain("How many (default: 2)");
		// A false boolean default is the flag's plain meaning, not a note.
		expect(help).toContain("Say less");
		expect(help).not.toContain("Say less (default: false)");
		expect(help).toContain("--[no-]enabled");
		expect(help).toContain("Toggle (default: true)");
		expect(help).toContain("$ yello orgs use acme");
	});

	test("agent help includes the required global selector in usage, flags, and examples", () => {
		const help = renderHelp(
			context({
				name: "send",
				description: "Send a message",
				commandPath: ["chats", "send"],
				args: {
					chat: { type: "positional", description: "Chat ID" },
					message: { type: "positional", description: "Message" },
					...commonArgs,
				},
			}),
		);

		expect(help).toContain("yello --session <key> chats send <chat> <message> [flags]");
		expect(help).toContain("--session <key>  Select the local agent identity");
		expect(help).toContain('$ yello --session <key> chats send <chat> "Hello"');
	});

	test("mixed identity help keeps human usage and explains the agent session requirement", () => {
		const help = renderHelp(
			context({
				name: "whoami",
				description: "Show current session info",
				commandPath: ["whoami"],
				args: {
					agent: { type: "boolean", description: "Show the agent identity" },
					...commonArgs,
				},
			}),
		);

		expect(help).toContain("yello whoami [flags]");
		expect(help).not.toContain("yello --session <key> whoami [flags]");
		expect(help).toContain("--session <key>  Select the local agent identity; required with --agent");
		expect(help).toContain("$ yello --session <key> whoami --agent");
	});

	test("update help presents its value-taking version flag without the global duplicate", () => {
		const help = renderHelp(
			context({
				name: "update",
				description: "Update Yello",
				commandPath: ["update"],
				args: {
					"target-version": { type: "string", description: "Install an exact version" },
					...commonArgs,
				},
			}),
		);

		expect(help).toContain("--version <version>");
		expect(help).not.toContain("-v, --version");
	});
});
