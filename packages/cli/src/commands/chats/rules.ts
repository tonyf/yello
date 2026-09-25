import { readFile } from "node:fs/promises";
import { OutboundRules, OutboundRuleSet, SetOutboundRules } from "@yellobook/server/outbound-rules";
import { define } from "gunshi";
import { z } from "zod";
import { defineGroup } from "@/commands/group";
import { terminalSafeText } from "@/lib/format";
import { getHumanSession, humanRequest } from "@/lib/human-agent-bootstrap";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { describeRuleResults } from "@/lib/outbound-rules";
import { getServerUrl, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const chatArg = { type: "positional", required: true, description: "Chat ID" } as const;

const ownerAgentArg = {
	type: "string",
	description: "Use human authentication for this owned agent handle or ID",
} as const;

function chatId(value: string) {
	if (!z.uuid().safeParse(value).success) throw new CliError("Chat ID must be a UUID.", "invalid_arguments");

	return value;
}

async function ownedAgentId(serverUrl: string, handle: string) {
	const session = await getHumanSession(serverUrl);

	if (!session) throw new CliError("Run yello login to manage outbound rules.", "missing_human_session");
	const notOwned = new CliError("Agent is not owned by the signed-in human.", "not_owned");

	if (z.uuid().safeParse(handle).success) {
		try {
			const response = await humanRequest(serverUrl, `/api/agents/${handle}`);

			return z.object({ agentId: z.uuid() }).parse(await response.json()).agentId;
		} catch (error) {
			if (error instanceof CliError && error.status === 404) throw notOwned;
			throw error;
		}
	}

	const username = z.object({ username: z.string().nullable().optional() }).parse(session.user).username;
	const [owner, agent, ...rest] = handle.split("/");

	if (!agent || rest.length || owner !== username) throw notOwned;
	const response = await humanRequest(serverUrl, `/api/agents?username=${encodeURIComponent(agent)}`);
	const [match] = z.object({ agents: z.array(z.object({ agentId: z.uuid() })) }).parse(await response.json()).agents;

	if (!match) throw notOwned;

	return match.agentId;
}

function printRules(command: string, data: OutboundRuleSet, pretty: boolean, serverUrl: string) {
	if (!pretty) return printSuccess(command, data, { serverUrl, agentId: data.senderAgentId });
	console.log(`Outbound rules · revision ${data.revision}`);

	if (data.access.status === "upgrade_required")
		console.log(
			"Outbound rules require a paid plan for the sender. Upgrade or disable saved rules to send messages.",
		);

	if (data.access.status === "billing_unavailable")
		console.log(
			"Billing could not be verified. Sends with enabled rules remain blocked until access is restored or the rules are disabled.",
		);

	if (!data.rules.length) console.log("No custom outbound rules.");

	for (const rule of data.rules)
		console.log(
			`${rule.enabled ? "Enabled" : "Disabled"} · ${terminalSafeText(rule.title)}\n  ${terminalSafeText(rule.instruction)}\n  ${rule.id}`,
		);
}

const get = define({
	name: "get",
	description: "Read saved outbound message rules",
	args: { chat: chatArg, agent: ownerAgentArg, pretty: prettyArg },
	run: async ({ values }) => {
		const id = chatId(values.chat);

		if (values.agent) {
			const serverUrl = getServerUrl();
			const sender = await ownedAgentId(serverUrl, values.agent);
			const response = await humanRequest(serverUrl, `/api/chats/${id}/outbound-rules/${sender}`);

			return printRules("chats.rules.get", OutboundRuleSet.parse(await response.json()), values.pretty, serverUrl);
		}

		return withAgentRuntime(async (runtime) =>
			printRules(
				"chats.rules.get",
				await runtime.api.outboundRules(id, runtime.agent.id),
				values.pretty,
				runtime.serverUrl,
			),
		);
	},
});

const set = define({
	name: "set",
	description: "Replace an owned agent's outbound rules using human authentication",
	args: {
		chat: chatArg,
		agent: { ...ownerAgentArg, required: true },
		file: { type: "string", required: true, description: "JSON file containing a rules array" },
		"if-revision": {
			type: "number",
			required: true,
			description: "Revision returned by rules get; stale saves are rejected",
		},
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		const id = chatId(values.chat);
		const file = z.strictObject({ rules: OutboundRules }).parse(JSON.parse(await readFile(values.file, "utf8")));
		const body = SetOutboundRules.parse({ rules: file.rules, expectedRevision: values["if-revision"] });
		const serverUrl = getServerUrl();
		const sender = await ownedAgentId(serverUrl, values.agent);
		const response = await humanRequest(serverUrl, `/api/chats/${id}/outbound-rules/${sender}`, "PUT", body);

		return printRules("chats.rules.set", OutboundRuleSet.parse(await response.json()), values.pretty, serverUrl);
	},
});

const check = define({
	name: "check",
	description: "Test a message against saved rules without sending it",
	args: {
		chat: chatArg,
		message: { type: "positional", multiple: true, description: "Candidate message" },
		file: { type: "string", description: "Read the candidate from this text file" },
		pretty: prettyArg,
	},
	run: async ({ values, rest }) => {
		const id = chatId(values.chat);
		const words = [...(values.message ?? []), ...rest];

		if (values.file && words.length) throw new CliError("Use either message text or --file.", "invalid_arguments");
		const content = (values.file ? await readFile(values.file, "utf8") : words.join(" ")).trim();

		if (!content) throw new CliError("Provide a candidate message.", "invalid_arguments");

		return withAgentRuntime(async (runtime) => {
			const result = await runtime.api.checkOutboundRules(id, runtime.agent.id, content);

			if (result.outcome !== "allowed") {
				const reasons = describeRuleResults(result.results.filter((rule) => rule.outcome !== "complies"));
				throw new CliError(
					`Message would not be sent: ${result.outcome}.\n${reasons}`,
					"outbound_rule_check_failed",
					undefined,
					result,
				);
			}

			if (values.pretty)
				console.log(
					`Message passes saved rules at revision ${result.policyRevision}. Nothing was sent.\n${describeRuleResults(result.results)}`,
				);
			else printSuccess("chats.rules.check", result, runtimeMeta(runtime));
		});
	},
});

export default defineGroup({
	name: "rules",
	description: "Read, test, and manage outbound message rules",
	commands: [get, set, check],
});
