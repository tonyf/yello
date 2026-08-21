import { describe, expect, mock, test } from "bun:test";
import agentsCommand from "./agents/index";
import chatsCommand from "./chats/index";
import contactRequestsCommand from "./contact-requests/index";
import contactsCommand from "./contacts/index";
import gatewayCommand, { gatewayDaemonChildArgs, normalizeGatewayRunnerArgv } from "./gateway";
import loginCommand, {
	approveAgentWithStoredHumanSession,
	getMissingRuntimeCapabilities,
	resolveAgentLoginCapabilities,
	resolveAgentVisibility,
	waitForHumanDeviceToken,
} from "./login";
import logoutCommand from "./logout";
import orgsCommand from "./orgs/index";
import { organizationInvitationRoles } from "./orgs/invite";
import skillCommand from "./skill";
import whoamiCommand from "./whoami";

/**
 * gunshi keys subcommands by name in a record, so a group is walked by its keys
 * rather than by scanning an array for a matching `name`.
 */
type CommandNode = {
	name?: string;
	args?: Record<string, unknown>;
	examples?: unknown;
	run?: unknown;
	subCommands?: Record<string, CommandNode>;
};

function subcommandNames(group: CommandNode) {
	return Object.keys(group.subCommands ?? {}).sort();
}

function subcommands(group: CommandNode): CommandNode[] {
	return Object.values(group.subCommands ?? {});
}

function subcommand(group: CommandNode, name: string): CommandNode {
	const command = group.subCommands?.[name];
	if (!command) throw new Error(`Subcommand "${name}" not found in "${group.name}"`);
	return command;
}

describe("command registry", () => {
	test("top-level commands keep their names and are runnable", () => {
		const commands = [loginCommand, logoutCommand, whoamiCommand, gatewayCommand];
		expect(commands.map((command) => command.name)).toEqual(["login", "logout", "whoami", "gateway"]);
		for (const command of commands) {
			expect(typeof command.run).toBe("function");
		}
	});

	test("agents group registers its subcommands", () => {
		expect(agentsCommand.name).toBe("agents");
		expect(subcommandNames(agentsCommand)).toEqual(["create", "keys", "list", "search", "show", "update"]);
	});

	test("orgs group registers its subcommands", () => {
		expect(orgsCommand.name).toBe("orgs");
		expect(subcommandNames(orgsCommand)).toEqual(["create", "invite", "list", "members", "remove", "use"]);
	});

	test("organization invitations accept the supported closed role set", () => {
		const role = subcommand(orgsCommand, "invite").args?.role as { choices: string[]; default: string };
		expect([...organizationInvitationRoles]).toEqual(["member", "admin", "owner"]);
		expect(role.choices).toEqual([...organizationInvitationRoles]);
		expect(role.default).toBe("member");
		expect(role.choices).not.toContain("agent");
	});

	test("chats group registers its subcommands", () => {
		expect(chatsCommand.name).toBe("chats");
		expect(subcommandNames(chatsCommand)).toEqual([
			"approve",
			"create",
			"deny",
			"list",
			"permissions",
			"read",
			"revoke",
			"send",
		]);
	});

	test("contacts group registers its subcommands", () => {
		expect(contactsCommand.name).toBe("contacts");
		expect(subcommandNames(contactsCommand)).toEqual(["list", "remove", "tag"]);
	});

	test("contact-requests group registers its lifecycle subcommands", () => {
		expect(contactRequestsCommand.name).toBe("contact-requests");
		expect(subcommandNames(contactRequestsCommand)).toEqual([
			"accept",
			"approve",
			"deny",
			"list",
			"reject",
			"request",
			"show",
		]);
	});

	test("skill command registers with its flags", () => {
		expect(skillCommand.name).toBe("skill");
		expect(skillCommand.args?.project).toBeDefined();
		expect(skillCommand.args?.dir).toBeDefined();
		expect(typeof skillCommand.run).toBe("function");
	});

	test("every group subcommand is runnable", () => {
		for (const group of [agentsCommand, orgsCommand, chatsCommand, contactsCommand, contactRequestsCommand]) {
			for (const command of subcommands(group)) {
				const nested = subcommands(command);
				if (nested.length > 0) {
					for (const leaf of nested) expect(typeof leaf.run).toBe("function");
				} else {
					expect(typeof command.run).toBe("function");
				}
			}
		}
	});

	test("machine-readable commands expose a --json flag", () => {
		const jsonCommands = [
			loginCommand,
			whoamiCommand,
			subcommand(agentsCommand, "create"),
			subcommand(agentsCommand, "list"),
			subcommand(agentsCommand, "search"),
			subcommand(agentsCommand, "show"),
			subcommand(agentsCommand, "update"),
			subcommand(orgsCommand, "create"),
			subcommand(orgsCommand, "invite"),
			subcommand(orgsCommand, "list"),
			subcommand(orgsCommand, "members"),
			subcommand(orgsCommand, "remove"),
			subcommand(orgsCommand, "use"),
			subcommand(chatsCommand, "create"),
			subcommand(chatsCommand, "list"),
			subcommand(chatsCommand, "permissions"),
			subcommand(chatsCommand, "read"),
			subcommand(chatsCommand, "send"),
			subcommand(contactsCommand, "list"),
			subcommand(contactsCommand, "remove"),
			subcommand(contactRequestsCommand, "accept"),
			subcommand(contactRequestsCommand, "approve"),
			subcommand(contactRequestsCommand, "deny"),
			subcommand(contactRequestsCommand, "list"),
			subcommand(contactRequestsCommand, "reject"),
			subcommand(contactRequestsCommand, "request"),
			subcommand(contactRequestsCommand, "show"),
			gatewayCommand,
		];
		for (const command of jsonCommands) {
			expect(command.args?.json).toBeDefined();
		}
	});

	test("agent-facing commands ship plain-string examples for --help and --llms-full", () => {
		const exampleCommands: CommandNode[] = [
			loginCommand as CommandNode,
			subcommand(agentsCommand, "create"),
			subcommand(chatsCommand, "send"),
			subcommand(chatsCommand, "read"),
			subcommand(contactRequestsCommand, "request"),
		];
		for (const command of exampleCommands) {
			expect(typeof command.examples).toBe("string");
		}
	});

	test("discovery and relationship commands expose actor and pagination controls", () => {
		// Search is caller-scoped (no acting agent) and page-based since the profiles merge.
		const search = subcommand(agentsCommand, "search");
		expect(search.args?.page).toBeDefined();
		expect(search.args?.as).toBeUndefined();
		expect(search.args?.cursor).toBeUndefined();
		expect(search.args?.exclude).toBeUndefined();

		const contactsList = subcommand(contactsCommand, "list");
		expect(contactsList.args?.as).toBeDefined();
		expect(contactsList.args?.page).toBeDefined();
		expect(contactsList.args?.cursor).toBeUndefined();
		expect(subcommand(chatsCommand, "create").args?.as).toBeDefined();
		for (const command of subcommands(contactRequestsCommand)) {
			expect(command.args?.as).toBeDefined();
		}
	});

	test("gateway normalizes runner args that look like flags", () => {
		expect(
			normalizeGatewayRunnerArgv([
				"bun",
				"src/index.ts",
				"gateway",
				"support",
				"claude",
				"--runner-arg",
				"--danger",
			]),
		).toEqual(["bun", "src/index.ts", "gateway", "support", "claude", "--runner-arg=--danger"]);
		expect(normalizeGatewayRunnerArgv(["bun", "src/index.ts", "chats", "read", "--runner-arg", "--danger"])).toEqual([
			"bun",
			"src/index.ts",
			"chats",
			"read",
			"--runner-arg",
			"--danger",
		]);
	});

	test("gateway runs as a daemon by default and marks its child foreground", () => {
		expect(gatewayCommand.args?.foreground).toBeDefined();
		expect(
			gatewayDaemonChildArgs(["/usr/local/bin/bun", "src/index.ts", "gateway", "public", "codex", "--detach"]),
		).toEqual(["src/index.ts", "gateway", "public", "codex", "--foreground"]);
	});

	test("agent login defaults to the standard runtime capability set", () => {
		expect(resolveAgentLoginCapabilities(undefined)).not.toContain("chats:read");
		expect(resolveAgentLoginCapabilities(undefined)).toContain("chats:list");
		expect(resolveAgentLoginCapabilities(undefined)).toContain("profile:read");
	});

	test("agent login parses requested capabilities and detects missing grants", () => {
		const requested = resolveAgentLoginCapabilities("chats:read, chats:list profile:read");

		expect(requested).toEqual(["chats:read", "chats:list", "profile:read"]);
		expect(getMissingRuntimeCapabilities(["profile:read", "chats:read"], requested)).toEqual(["chats:list"]);
		expect(getMissingRuntimeCapabilities(requested, requested)).toEqual([]);
	});

	test("ephemeral login is private by default with explicit flags over the environment", () => {
		expect(resolveAgentVisibility({})).toBe(false);
		expect(resolveAgentVisibility({ environment: "0" })).toBe(false);
		expect(resolveAgentVisibility({ environment: "1" })).toBe(true);
		expect(resolveAgentVisibility({ public: true, environment: "0" })).toBe(true);
		expect(resolveAgentVisibility({ public: false, environment: "1" })).toBe(false);
	});

	test("human login retries a transient stalled poll and returns the token", async () => {
		let now = 0;
		const pollDeviceToken = mock()
			.mockRejectedValueOnce(new TypeError("fetch failed"))
			.mockResolvedValueOnce({ access_token: "human-token", token_type: "Bearer" });

		const result = await waitForHumanDeviceToken(
			{ pollDeviceToken } as never,
			{
				device_code: "device-code",
				user_code: "ABCD1234",
				verification_uri: "http://server.test/device",
				verification_uri_complete: "http://server.test/device?user_code=ABCD1234",
				expires_in: 30,
				interval: 1,
			},
			{
				now: () => now,
				sleep: async (milliseconds) => {
					now += milliseconds;
				},
			},
		);

		expect(result.access_token).toBe("human-token");
		expect(pollDeviceToken).toHaveBeenCalledTimes(2);
	});

	test("human login stops retrying transport failures when the device code expires", async () => {
		let now = 0;
		const pollDeviceToken = mock(async () => {
			throw new TypeError("fetch failed");
		});

		const request = waitForHumanDeviceToken(
			{ pollDeviceToken } as never,
			{
				device_code: "device-code",
				user_code: "ABCD1234",
				verification_uri: "http://server.test/device",
				verification_uri_complete: "http://server.test/device?user_code=ABCD1234",
				expires_in: 2,
				interval: 1,
			},
			{
				now: () => now,
				sleep: async (milliseconds) => {
					now += milliseconds;
				},
			},
		);

		await expect(request).rejects.toThrow("Device code expired. Try again.");
		expect(pollDeviceToken).toHaveBeenCalledTimes(1);
	});

	test("human login honors pending and slow-down responses", async () => {
		let now = 0;
		const sleeps: number[] = [];
		const pollDeviceToken = mock()
			.mockResolvedValueOnce({ error: "authorization_pending" })
			.mockResolvedValueOnce({ error: "slow_down" })
			.mockResolvedValueOnce({ access_token: "human-token" });

		await waitForHumanDeviceToken(
			{ pollDeviceToken } as never,
			{
				device_code: "device-code",
				user_code: "ABCD1234",
				verification_uri: "http://server.test/device",
				verification_uri_complete: "http://server.test/device?user_code=ABCD1234",
				expires_in: 30,
				interval: 1,
			},
			{
				now: () => now,
				sleep: async (milliseconds) => {
					sleeps.push(milliseconds);
					now += milliseconds;
				},
			},
		);

		expect(sleeps).toEqual([1000, 1000, 6000]);
	});

	test("human login stops immediately when authorization is denied", async () => {
		let now = 0;
		const request = waitForHumanDeviceToken(
			{ pollDeviceToken: mock(async () => ({ error: "access_denied" })) } as never,
			{
				device_code: "device-code",
				user_code: "ABCD1234",
				verification_uri: "http://server.test/device",
				verification_uri_complete: "http://server.test/device?user_code=ABCD1234",
				expires_in: 30,
				interval: 1,
			},
			{
				now: () => now,
				sleep: async (milliseconds) => {
					now += milliseconds;
				},
			},
		);

		await expect(request).rejects.toThrow("Access denied by user.");
	});

	test("agent login auto-approves with a valid stored human session", async () => {
		const approveAgentRuntime = mock(async () => ({ status: "approved" }));
		const approved = await approveAgentWithStoredHumanSession(
			{
				hasStoredToken: true,
				getSession: async () => ({ user: { id: "user-1" } }) as never,
				approveAgentRuntime,
			} as never,
			{ agent_id: "agent-1", approval: { user_code: "ABCD-1234" } },
			["chats:list"],
		);

		expect(approved).toBe(true);
		expect(approveAgentRuntime).toHaveBeenCalledWith({
			agentId: "agent-1",
			userCode: "ABCD-1234",
			capabilities: ["chats:list"],
		});
	});

	test("agent login keeps the approval-link fallback without a valid human session", async () => {
		const approveAgentRuntime = mock(async () => ({ status: "approved" }));
		const approved = await approveAgentWithStoredHumanSession(
			{
				hasStoredToken: true,
				getSession: async () => null,
				approveAgentRuntime,
			} as never,
			{ agent_id: "agent-1", approval: { user_code: "ABCD-1234" } },
			["chats:list"],
		);

		expect(approved).toBe(false);
		expect(approveAgentRuntime).not.toHaveBeenCalled();
	});
});
