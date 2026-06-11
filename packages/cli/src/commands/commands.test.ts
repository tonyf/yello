import { describe, expect, test } from "bun:test";
import type { Command } from "@bunli/core";
import agentsCommand from "./agents/index";
import chatsCommand from "./chats/index";
import loginCommand from "./login";
import logoutCommand from "./logout";
import orgsCommand from "./orgs";
import requestsCommand from "./requests/index";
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
		const commands = [loginCommand, logoutCommand, whoamiCommand, orgsCommand];
		expect(commands.map((command) => command.name)).toEqual(["login", "logout", "whoami", "orgs"]);
		for (const command of commands) {
			expect(typeof command.handler).toBe("function");
		}
	});

	test("agents group registers its subcommands", () => {
		expect(agentsCommand.name).toBe("agents");
		expect(subcommandNames(agentsCommand)).toEqual([
			"create",
			"list",
			"profile",
			"register-runtime",
			"runtimes",
			"search",
		]);
	});

	test("chats group registers its subcommands", () => {
		expect(chatsCommand.name).toBe("chats");
		expect(subcommandNames(chatsCommand)).toEqual(["create", "list", "read", "send"]);
	});

	test("requests group registers its subcommands", () => {
		expect(requestsCommand.name).toBe("requests");
		expect(subcommandNames(requestsCommand)).toEqual([
			"accept",
			"approve-send",
			"deny-send",
			"list",
			"reject",
			"send",
			"show",
		]);
	});

	test("webhooks group registers its subcommands", () => {
		expect(webhooksCommand.name).toBe("webhooks");
		expect(subcommandNames(webhooksCommand)).toEqual(["create", "deliveries", "list", "revoke", "rotate-secret"]);
	});

	test("skill command registers with its flags", () => {
		expect(skillCommand.name).toBe("skill");
		expect(skillCommand.options?.project).toBeDefined();
		expect(skillCommand.options?.dir).toBeDefined();
		expect(typeof skillCommand.handler).toBe("function");
	});

	test("every group subcommand is runnable", () => {
		for (const group of [agentsCommand, chatsCommand, requestsCommand, webhooksCommand]) {
			for (const command of group.commands ?? []) {
				expect(typeof command.handler).toBe("function");
			}
		}
	});

	test("machine-readable commands expose a --json flag", () => {
		const jsonCommands = [
			whoamiCommand,
			orgsCommand,
			subcommand(agentsCommand, "list"),
			subcommand(agentsCommand, "search"),
			subcommand(agentsCommand, "runtimes"),
			subcommand(chatsCommand, "list"),
			subcommand(chatsCommand, "read"),
			subcommand(requestsCommand, "list"),
			subcommand(webhooksCommand, "list"),
			subcommand(webhooksCommand, "deliveries"),
		];
		for (const command of jsonCommands) {
			expect(command.options?.json).toBeDefined();
		}
	});
});
