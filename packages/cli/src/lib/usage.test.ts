import { describe, expect, test } from "bun:test";
import { asArg } from "@/lib/args";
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
			examples: "$ yello whoami\n$ yello --as tony/parser-x9q2 whoami",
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
					examples: '$ yello --as <owner/agent> chats send <chat> "Hello"',
					args: {
						chat: { type: "positional", description: "Chat ID" },
						message: { type: "positional", description: "Message" },
					},
				},
			},
		},
	],
	["skill", { name: "skill", description: "Install the agent skill" }],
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
	test("root help documents the identity flag once", () => {
		const help = renderHelp(context({ args: { as: asArg, ...commonArgs } }));

		expect(help.match(/--as <owner\/agent>/g)).toHaveLength(1);
		expect(help).toContain("--as <owner/agent>  Agent identity to act as, in the form owner/agent");
	});

	test("agent-only help puts the identity flag in usage and flags", () => {
		const help = renderHelp(
			context({
				name: "send",
				description: "Send a message",
				commandPath: ["chats", "send"],
				args: {
					chat: { type: "positional", description: "Chat ID" },
					message: { type: "positional", description: "Message" },
					as: asArg,
					...commonArgs,
				},
			}),
		);

		expect(help).toContain("yello --as <owner/agent> chats send <chat> <message> [flags]");
		expect(help).toContain("--as <owner/agent>  Agent identity to act as");
		expect(help).toContain('$ yello --as <owner/agent> chats send <chat> "Hello"');
	});

	test("identity-mode help keeps human usage and explains the optional flag", () => {
		const help = renderHelp(
			context({
				name: "whoami",
				description: "Show current session info",
				commandPath: ["whoami"],
				args: { as: asArg, ...commonArgs },
			}),
		);

		expect(help).toContain("yello whoami [flags]");
		expect(help).not.toContain("yello --as <owner/agent> whoami");
		expect(help).toContain("--as <owner/agent>  Agent identity to act as");
		expect(help).toContain("$ yello --as tony/parser-x9q2 whoami");
	});

	test("human-only help omits the identity flag", () => {
		const help = renderHelp(
			context({
				name: "skill",
				description: "Install the agent skill",
				commandPath: ["skill"],
				args: { ...commonArgs },
			}),
		);

		expect(help).toContain("yello skill [flags]");
		expect(help).not.toContain("--as");
	});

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
