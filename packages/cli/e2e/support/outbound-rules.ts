import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { CliE2EHarness } from "./harness";
import type { AgentProfile, CliResult } from "./types";

function succeeded(result: CliResult) {
	expect(result.exitCode, result.stderr).toBe(0);

	return z
		.object({ formatVersion: z.literal(2), ok: z.literal(true), data: z.record(z.string(), z.unknown()) })
		.parse(result.json).data;
}

function failed(result: CliResult) {
	expect(result.exitCode).not.toBe(0);
	expect(result.stdout).toBe("");

	return z
		.object({
			formatVersion: z.literal(2),
			ok: z.literal(false),
			error: z.object({ code: z.string(), details: z.record(z.string(), z.unknown()).optional() }),
		})
		.parse(JSON.parse(result.stderr)).error;
}

export async function exerciseOutboundRules(harness: CliE2EHarness, sender: AgentProfile, chatId: string) {
	const cli = harness.alice;
	const handle = `${harness.fixtures.alice.username}/${sender.username}`;
	expect(succeeded(await cli.run(["chats", "rules", "get", chatId]))).toMatchObject({ revision: 0, rules: [] });
	expect(succeeded(await cli.run(["chats", "rules", "check", chatId, "A sample message."]))).toMatchObject({
		outcome: "allowed",
		policyRevision: 0,
	});
	// The earlier native-hook scenario intentionally logs the human out.
	const login = cli.spawn(["login", "--headless"]);
	const Approval = z.object({ type: z.literal("login.approval_required"), data: z.object({ userCode: z.string() }) });
	const event = Approval.parse(await login.readJsonLine((value) => Approval.safeParse(value).success, 30000));
	await harness.aliceHuman.approveDevice(event.data.userCode);
	expect((await login.waitForExit()).exitCode).toBe(0);

	const file = join(harness.temporaryRoot, "outbound-rules.json");
	const rule = { id: crypto.randomUUID(), title: "Pricing", instruction: "Do not offer discounts.", enabled: false };
	writeFileSync(file, JSON.stringify({ rules: [rule] }));
	const args = ["chats", "rules", "set", chatId, "--agent", handle, "--file", file, "--if-revision"];
	expect(failed(await cli.run([...args, "0"]))).toMatchObject({ code: "outbound_rule_authoring_unavailable" });
	expect(succeeded(await cli.run(["chats", "rules", "get", chatId, "--agent", sender.id]))).toMatchObject({
		revision: 0,
		rules: [],
	});
	writeFileSync(file, JSON.stringify({ rules: [] }));
	expect(succeeded(await cli.run([...args, "0"]))).toMatchObject({ revision: 1, rules: [] });
	expect(failed(await cli.run([...args, "0"]))).toMatchObject({ code: "outbound_rules_conflict" });

	// Seed an already-enabled revision to simulate loss of provider configuration after rollout.
	await harness.sql`update chat_outbound_rule_set set rules=${JSON.stringify([{ ...rule, enabled: true }])}::text::jsonb, revision=2 where "chatId"=${chatId} and "senderAgentId"=${sender.id}`;
	const before = succeeded(await cli.run(["delivery", "inspect", "--chat", chatId]));
	const requestId = crypto.randomUUID();

	const failure = failed(
		await cli.run(["chats", "send", chatId, "This must remain unsent.", "--request-id", requestId]),
	);

	expect(failure).toMatchObject({
		code: "outbound_rule_validation_unavailable",
		details: { operationId: requestId, policyRevision: 2, mutation: "none", chatId, senderAgentId: sender.id },
	});
	const after = succeeded(await cli.run(["delivery", "inspect", "--chat", chatId]));
	expect(after.tail).toBe(before.tail);

	const history = z
		.object({ data: z.array(z.object({ operationId: z.string(), policyRevision: z.number(), outcome: z.string() })) })
		.parse(await harness.aliceHuman.getRuleRejections(chatId, sender.id));

	expect(history.data).toContainEqual({ operationId: requestId, policyRevision: 2, outcome: "unavailable" });
	await expect(harness.bobHuman.getRuleRejections(chatId, sender.id)).rejects.toMatchObject({ status: 404 });
	const ipc = await cli.deliveryEnvironment(chatId);
	expect(succeeded(await cli.run(["delivery", "status"], { env: ipc }))).toMatchObject({ paused: false });
	expect(failed(await cli.run(["chats", "rules", "check", chatId, "Still cannot validate."]))).toMatchObject({
		code: "outbound_rule_validation_unavailable",
	});
	expect(succeeded(await harness.bob.run(["chats", "rules", "get", chatId]))).toMatchObject({
		revision: 0,
		rules: [],
	});
	writeFileSync(file, JSON.stringify({ rules: [] }));
	expect(succeeded(await cli.run([...args, "2"]))).toMatchObject({ revision: 3, rules: [] });
	expect(succeeded(await cli.run(["chats", "send", chatId, "Rules cleared by the owner."]))).toHaveProperty("records");
	expect((await cli.run(["logout"])).exitCode).toBe(0);
}
