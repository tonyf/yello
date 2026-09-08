import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SESSION_COMMAND_BUDGET_MS } from "@/lib/delivery/constants";
import { DeliveryDatabase } from "@/lib/delivery/database";
import { deadline, selected } from "@/lib/delivery/fixtures/journal";
import { lifecycleFixture } from "@/lib/delivery/fixtures/lifecycle";

const resetRefusalBudgetMs = 550;

test("reset refuses a live database handle, including an endpoint holder", () => {
	const f = lifecycleFixture();
	const r = selected(f.journal);
	f.journal.acquireEndpoint(r.id, r.assignment_revision, "maintenance", Date.now(), deadline());
	expect(() =>
		DeliveryDatabase.reset({ configDir: f.configDir, deadline: performance.now() + resetRefusalBudgetMs }),
	).toThrow(expect.objectContaining({ code: "receiver_locked" }));
	expect(existsSync(join(f.configDir, "delivery", "journal.sqlite"))).toBe(true);
	expect(existsSync(join(f.configDir, "delivery", "journal.reset"))).toBe(false);
});

test("reset command never interprets SQLite, removes files, and completes an interrupted marker", () => {
	const f = lifecycleFixture();
	f.raw.close();
	f.database.close();
	const directory = join(f.configDir, "delivery");
	for (const name of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm", "journal.reset"])
		writeFileSync(join(directory, name), "unsupported");
	const read = DeliveryDatabase.open({ mode: "read", configDir: f.configDir });
	expect(() => read.transaction(performance.now() + SESSION_COMMAND_BUDGET_MS, () => null)).toThrow(
		expect.objectContaining({ code: "journal_unavailable" }),
	);
	read.close();
	expect(DeliveryDatabase.reset({ deadline: performance.now() + SESSION_COMMAND_BUDGET_MS })).toEqual({
		discarded: true,
	});
	for (const name of ["journal.sqlite", "journal.sqlite-wal", "journal.sqlite-shm", "journal.reset"])
		expect(existsSync(join(directory, name))).toBe(false);
	expect(DeliveryDatabase.reset({ deadline: performance.now() + SESSION_COMMAND_BUDGET_MS })).toEqual({
		discarded: false,
	});
});

test("real CLI delivery read, reply, ack, resolve and forget-source emit the §14 success documents", async () => {
	const { createHash } = await import("node:crypto");
	const { attempt, baseline, enqueue, chatId, generation, identityId, runtimeId } = await import(
		"@/lib/delivery/fixtures/journal"
	);
	const { runtimeFixture, entry } = await import("@/lib/delivery/fixtures/runtime");
	const { reserve } = await import("@/lib/delivery/offer");
	const f = await runtimeFixture("codex");
	const r = f.receiver;
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	const offered = reserve(f.journal, r.id, { receiver: r, fences: a, via: "hook", deadline: deadline() });
	if (!offered) throw new Error("Expected offer");
	const env = { ...f.env, CODEX_THREAD_ID: "one", CLAUDE_CODE_SESSION_ID: "", AI_AGENT: "test" };
	const run = async (command: string, args: string[]) => {
		const child = Bun.spawn([process.execPath, entry, "delivery", command, ...args], {
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [stdout, stderr, code] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
			child.exited,
		]);
		expect(code, stderr).toBe(0);
		const output = JSON.parse(stdout);
		expect(output).toMatchObject({ formatVersion: 2, command: `delivery.${command}`, ok: true, meta: {} });
		return output.data;
	};
	try {
		f.api.httpResponses.set(`GET /api/chats/${chatId}/messages`, () =>
			Response.json({
				data: [
					{
						seqNum: 0,
						body: JSON.stringify({
							chatId,
							clientMessageId: "message-0",
							fromAgentId: runtimeId,
							toAgentId: identityId,
							content: "CLI body",
							contentSha256: "hash",
							signature: { kid: "key", alg: "EdDSA", value: "sig", createdAt: generation },
						}),
					},
				],
				tail: 1,
			}),
		);
		const args = ["--receiver", r.id, "--batch", offered.batchId, "--revision", r.assignment_revision];
		expect(await run("read", args)).toEqual({
			batchId: offered.batchId,
			receiverId: r.id,
			chatId,
			generation,
			redelivery: false,
			messages: [
				{ position: "0", messageId: "message-0", fromAgentId: runtimeId, createdAt: generation, body: "CLI body" },
			],
		});
		let sent: unknown;
		f.api.httpResponses.set(`POST /api/chats/${chatId}/messages`, async (request) => {
			sent = await request.json();
			return Response.json({ message: { clientMessageId: "server-message" }, duplicate: false });
		});
		const clientMessageId = createHash("sha256")
			.update(JSON.stringify(["yello.reply.v3", identityId, chatId, generation, "0", "CLI reply"]))
			.digest("hex");
		expect(await run("reply", [...args, "--message", "CLI reply"])).toEqual({
			batchId: offered.batchId,
			messageId: "server-message",
			clientMessageId,
			duplicate: false,
		});
		expect(sent).toEqual({ content: "CLI reply", clientMessageId });
		expect(await run("ack", args)).toEqual({ batchId: offered.batchId, advanced: true });
		expect(await run("ack", args)).toEqual({ batchId: offered.batchId, advanced: false });
		const connection = f.journal.connect(r.id, a, "codex", Date.now(), deadline());
		if (!connection) throw new Error("No connection");
		f.journal.reserveProbe(r.id, { ...a, connectionGeneration: connection.generation }, Date.now(), deadline());
		expect(
			await run("ack", [
				"--receiver",
				r.id,
				"--batch",
				`probe-${connection.generation}`,
				"--revision",
				r.assignment_revision,
				"--connection",
				connection.generation,
			]),
		).toEqual({ batchId: `probe-${connection.generation}`, advanced: true });
		enqueue(f.journal, r, a, 1);
		const second = reserve(f.journal, r.id, { receiver: r, fences: a, via: "hook", deadline: deadline() });
		if (!second) throw new Error("No second offer");
		f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
		f.raw.run("UPDATE receiver SET enabled=0 WHERE id=?", [r.id]);
		expect(await run("resolve", ["--receiver", r.id, "--batch", second.batchId, "--action", "retry"])).toEqual({
			batchId: second.batchId,
			action: "retry",
			message: "Already-accepted native output is not retracted.",
		});
		expect(await run("forget-source", ["--receiver", r.id, "--chat", chatId])).toEqual({ chatId, action: "removed" });
	} finally {
		f.journal.releaseEndpoint(r.endpoint_key, a.owner, deadline());
		f.api.close();
	}
});
