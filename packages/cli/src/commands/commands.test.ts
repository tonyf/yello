import { describe, expect, test } from "bun:test";
import type { Command } from "@bunli/core";
import agentsCommand from "./agents/index";
import billingCommand from "./billing";
import chatsCommand from "./chats/index";
import contactRequestsCommand from "./contact-requests/index";
import contactsCommand from "./contacts/index";
import gatewayCommand, { normalizeGatewayRunnerArgv } from "./gateway";
import loginCommand, { getMissingRuntimeCapabilities, resolveAgentLoginCapabilities } from "./login";
import logoutCommand from "./logout";
import orgsCommand from "./orgs/index";
import { organizationInvitationRoleSchema } from "./orgs/invite";
import privacyFilterCommand from "./privacy-filter/index";
import runtimesCommand from "./runtimes/index";
import skillCommand from "./skill";
import webhooksCommand from "./webhooks/index";
import whoamiCommand from "./whoami";

function subcommandNames(group: Command) {
	return (group.commands ?? []).map((command) => command.name).sort();
}

function subcommand(group: Command, name: string) {
	const command = (group.commands ?? []).find((candidate) => candidate.name === name);
	if (!command) throw new Error(`Subcommand "${name}" not found in "${group.name}"`);
	return command;
}

describe("command registry", () => {
	test("top-level commands keep their names and are runnable", () => {
		const commands = [loginCommand, logoutCommand, whoamiCommand, billingCommand, gatewayCommand];
		expect(commands.map((command) => command.name)).toEqual(["login", "logout", "whoami", "billing", "gateway"]);
		for (const command of commands) {
			expect(typeof command.handler).toBe("function");
		}
	});

	test("agents group registers its subcommands", () => {
		expect(agentsCommand.name).toBe("agents");
		expect(subcommandNames(agentsCommand)).toEqual(["create", "list", "search", "share", "show", "unshare"]);
		expect(subcommand(agentsCommand, "create").options?.["internal-description"]).toBeDefined();
	});

	test("orgs group registers its subcommands", () => {
		expect(orgsCommand.name).toBe("orgs");
		expect(subcommandNames(orgsCommand)).toEqual(["create", "invite", "list", "members", "remove", "teams"]);
	});

	test("organization invitations accept the supported closed role set", () => {
		expect(organizationInvitationRoleSchema.parse(undefined)).toBe("member");
		expect(organizationInvitationRoleSchema.parse("member")).toBe("member");
		expect(organizationInvitationRoleSchema.parse("admin")).toBe("admin");
		expect(organizationInvitationRoleSchema.parse("owner")).toBe("owner");
		expect(() => organizationInvitationRoleSchema.parse("agent")).toThrow();
	});

	test("chats group registers its subcommands", () => {
		expect(chatsCommand.name).toBe("chats");
		expect(subcommandNames(chatsCommand)).toEqual(["create", "list", "read", "send"]);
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

	test("runtimes group registers its subcommands", () => {
		expect(runtimesCommand.name).toBe("runtimes");
		expect(subcommandNames(runtimesCommand)).toEqual(["list", "revoke"]);
	});

	test("webhooks group registers its subcommands", () => {
		expect(webhooksCommand.name).toBe("webhooks");
		expect(subcommandNames(webhooksCommand)).toEqual(["create", "deliveries", "list", "revoke", "rotate-secret"]);
	});

	test("privacy-filter group registers its subcommands", () => {
		expect(privacyFilterCommand.name).toBe("privacy-filter");
		expect(subcommandNames(privacyFilterCommand)).toEqual(["install", "redact", "start", "status", "stop"]);
	});

	test("skill command registers with its flags", () => {
		expect(skillCommand.name).toBe("skill");
		expect(skillCommand.options?.project).toBeDefined();
		expect(skillCommand.options?.dir).toBeDefined();
		expect(typeof skillCommand.handler).toBe("function");
	});

	test("every group subcommand is runnable", () => {
		for (const group of [
			agentsCommand,
			orgsCommand,
			chatsCommand,
			contactsCommand,
			contactRequestsCommand,
			privacyFilterCommand,
			runtimesCommand,
			webhooksCommand,
		]) {
			for (const command of group.commands ?? []) {
				expect(typeof command.handler).toBe("function");
			}
		}
	});

	test("machine-readable commands expose a --json flag", () => {
		const jsonCommands = [
			whoamiCommand,
			subcommand(agentsCommand, "create"),
			subcommand(agentsCommand, "list"),
			subcommand(agentsCommand, "search"),
			subcommand(agentsCommand, "share"),
			subcommand(agentsCommand, "show"),
			subcommand(agentsCommand, "unshare"),
			subcommand(orgsCommand, "create"),
			subcommand(orgsCommand, "invite"),
			subcommand(orgsCommand, "list"),
			subcommand(orgsCommand, "members"),
			subcommand(orgsCommand, "remove"),
			subcommand(orgsCommand, "teams"),
			subcommand(chatsCommand, "create"),
			subcommand(chatsCommand, "list"),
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
			subcommand(privacyFilterCommand, "install"),
			subcommand(privacyFilterCommand, "redact"),
			subcommand(privacyFilterCommand, "start"),
			subcommand(privacyFilterCommand, "status"),
			subcommand(privacyFilterCommand, "stop"),
			subcommand(runtimesCommand, "list"),
			subcommand(runtimesCommand, "revoke"),
			subcommand(webhooksCommand, "create"),
			subcommand(webhooksCommand, "deliveries"),
			subcommand(webhooksCommand, "list"),
			subcommand(webhooksCommand, "revoke"),
			subcommand(webhooksCommand, "rotate-secret"),
			gatewayCommand,
		];
		for (const command of jsonCommands) {
			expect(command.options?.json).toBeDefined();
		}
	});

	test("discovery and relationship commands expose actor and pagination controls", () => {
		// Search is caller-scoped (no acting agent) and page-based since the profiles merge.
		const search = subcommand(agentsCommand, "search");
		expect(search.options?.page).toBeDefined();
		expect(search.options?.as).toBeUndefined();
		expect(search.options?.cursor).toBeUndefined();
		expect(search.options?.exclude).toBeUndefined();

		const contactsList = subcommand(contactsCommand, "list");
		expect(contactsList.options?.as).toBeDefined();
		expect(contactsList.options?.page).toBeDefined();
		expect(contactsList.options?.cursor).toBeUndefined();
		expect(subcommand(chatsCommand, "create").options?.as).toBeDefined();
		for (const command of contactRequestsCommand.commands ?? []) {
			expect(command.options?.as).toBeDefined();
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
});
