import { expect } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "../../src/lib/agent-storage";
import { fakeCodexServer } from "../../src/lib/delivery/fixtures/fake-codex-server";
import { closeRegistration, readRegistration } from "../../src/lib/hooks/registration";
import type { CliE2EHarness } from "./harness";

const Status = z.object({
	total: z.number(),
	readConnections: z.number(),
	bufferedBytes: z.number(),
	chats: z.array(z.object({ chatId: z.string(), state: z.string() })),
	discovery: z.object({ lastComplete: z.number().nullable() }),
	diagnostics: z.object({
		lanes: z.object({
			foreground: z.object({ active: z.number(), queued: z.number() }),
			membership: z.object({ active: z.number(), queued: z.number() }),
			background: z.object({ active: z.number(), queued: z.number() }),
		}),
		effects: z.object({
			initialize: z.object({ inspections: z.number(), claims: z.number() }),
			lookup: z.object({ inspections: z.number() }),
			check: z.object({ inspections: z.number() }),
		}),
	}),
});

async function until(predicate: () => Promise<boolean>, label: string, timeout = 20000) {
	const end = Date.now() + timeout;

	while (!(await predicate())) {
		if (Date.now() >= end) throw new Error(`Timed out: ${label}`);
		await Bun.sleep(100);
	}
}

/** Compiled commands, real SQL/storage, and Redis delivery between separate server processes. */
// oxlint-disable-next-line complexity/complexity -- Keep these independently gated effects and their cleanup in one scenario.
export async function exerciseDiscoveryScheduling(harness: CliE2EHarness) {
	const sql = harness.sql;
	const storage = new FileAgentStorage(join(harness.alice.configDirectory, "state.json"));
	const native = ["discovery-receiver", "discovery-sender"].map((id) => ({ id, host: fakeCodexServer(id) }));
	const prefix = `e2e-disc-${harness.runId}-`;
	let release = () => {};

	const envFor = (id: string) => {
		const attachment = storage.getNativeAttachment(`codex:${id}`);

		if (!attachment) throw new Error(`Missing discovery attachment: ${id}`);

		return {
			CODEX_THREAD_ID: id,
			CLAUDE_CODE_SESSION_ID: "",
			YELLO_AGENT_SESSION: "",
			YELLO_NATIVE_REGISTRATION: attachment.connection.registration,
		};
	};

	const run = async (args: string[], id: string) => {
		const result = await harness.alice.spawn(args, { env: envFor(id) }).waitForExit();
		expect(result.exitCode, `${args.join(" ")}: ${result.stderr}`).toBe(0);

		return z.object({ data: z.record(z.string(), z.unknown()) }).parse(result.json).data;
	};

	const t0 = Date.now();
	let probing = false;
	const trace = (label: string, extra?: unknown) =>
		console.log("DIAGT", Date.now() - t0, label, extra === undefined ? "" : JSON.stringify(extra));
	try {
		const mutations = await harness.mutationClient();
		trace("mutation client");

		for (const { id, host } of native) {
			const started = await harness.alice.run(
				["hooks", "session-start", "--via", "codex", "--native-socket", host.path],
				{
					input: JSON.stringify({ hook_event_name: "SessionStart", session_id: id, cwd: harness.temporaryRoot }),
				},
			);

			expect(started.exitCode, started.stderr).toBe(0);
			await until(
				async () =>
					(await harness.alice.spawn(["delivery", "status"], { env: envFor(id) }).waitForExit()).exitCode === 0,
				`discovery manager for ${id}`,
			);
		}

		trace("sessions started");
		const receiver = native[0]!,
			sender = native[1]!;

		const receiverIdentity = storage.getNativeAttachment(`codex:${receiver.id}`)!.identity;
		const senderIdentity = storage.getNativeAttachment(`codex:${sender.id}`)!.identity;
		const retained = await run(["chats", "create", receiverIdentity.handle], sender.id);
		const retainedId = z.string().parse(retained.id);
		await run(["chats", "send", retainedId, "hold this receipt during deletion"], sender.id);

		const status = async (chat?: string) =>
			Status.parse(await run(["delivery", "status", ...(chat ? ["--chat", chat] : [])], receiver.id));
		const snap = async (label: string, chat?: string) => {
			const st = await status(chat);
			trace(label, {
				total: st.total,
				chats: chat ? st.chats : undefined,
				discovery: st.discovery,
				lanes: st.diagnostics.lanes,
				effects: st.diagnostics.effects,
			});
			return st;
		};

		await until(
			async () => (await status(retainedId)).chats[0]?.state === "waiting_for_ack",
			"retained input is presented",
		);
		expect((await status()).readConnections).toBe(0);
		trace("retained presented");
		await run(["delivery", "pause"], receiver.id);
		const peers = [];

		for (const suffix of ["background-one", "background-two", "foreground"]) {
			peers.push(
				await harness.aliceHuman.createPersistentAgent({
					name: suffix,
					username: `${prefix}${suffix}`,
					visibility: "private",
				}),
			);
		}

		const controlChats = [];

		for (const peer of peers)
			controlChats.push(await harness.aliceHuman.createChat(receiverIdentity.profileId, peer.id));
		trace("control chats created");
		probing = true;
		const probe = async (label: string, op: () => Promise<unknown>) => {
			while (probing) {
				const start = Date.now();
				await op().catch((error) => trace(`${label} probe error`, String(error)));
				const took = Date.now() - start;
				if (took > 500) trace(`${label} stall`, { took, endedAt: Date.now() - t0 });
				await Bun.sleep(100);
			}
		};
		const probes = [
			probe("db", () => sql`SELECT 1`),
			probe("server", () => fetch(`${harness.serverOrigin}/api/auth/ok`).then((r) => r.text())),
		];
		const stopProbes = async () => {
			probing = false;
			await Promise.all(probes);
		};
		const background = controlChats.slice(0, 2).map((chat) => chat.id);
		const foreground = controlChats[2]!.id;
		// Excluded metadata has no storage authority. Inspecting it would expose a reset error.
		trace("insert start");
		await sql`
			WITH peers AS (
				INSERT INTO agent_profile (id, name, username, user_id, kind, visibility, created_at, updated_at)
				SELECT gen_random_uuid(), 'excluded discovery fixture', ${prefix} || 'excluded-' || n,
					${harness.fixtures.alice.userId}::uuid, 'persistent', 'private', now(), now()
				FROM generate_series(1, 10000) n RETURNING id
			)
			INSERT INTO chat ("agentAId", "agentBId")
			SELECT LEAST(id, ${receiverIdentity.profileId}::uuid), GREATEST(id, ${receiverIdentity.profileId}::uuid) FROM peers
		`;
		trace("excluded rows inserted");
		const gate = harness.blockChatStorage(background);
		release = gate.release;
		await run(
			["delivery", "listen", "--peer", senderIdentity.profileId, "--peer", peers[0]!.id, "--peer", peers[1]!.id],
			receiver.id,
		);
		trace("listen returned");
		await until(async () => {
			const current = await snap("wait slots");

			return (
				current.total === 10004 &&
				current.diagnostics.lanes.background.active === 2 &&
				gate.entered().every((count) => count > 0)
			);
		}, "10,000 excluded rows and both blocked background slots");
		const before = await snap("before");
		expect(before.diagnostics.effects.initialize).toEqual({ inspections: 3, claims: 1 });
		expect(before.diagnostics.effects.lookup.inspections).toBe(0);
		expect(before.diagnostics.lanes.background.queued).toBe(0);
		await run(["chats", "send", foreground, "foreground passes blocked initialization"], receiver.id);
		expect((await status()).diagnostics.effects.initialize).toEqual({ inspections: 4, claims: 2 });
		expect((await status()).diagnostics.lanes.background.active).toBe(2);
		await snap("pre-delete", retainedId);
		const deletedAt = Date.now();
		expect(await mutations.deleteChat(retainedId)).toMatchObject({ id: retainedId });
		await until(
			async () => (await snap("wait retire", retainedId)).chats.length === 0,
			"cross-process invalidation retires ACK-blocked chat",
			4000,
		);
		const after = await status();
		expect(after.bufferedBytes).toBe(0);
		expect(after.diagnostics.lanes.background.active).toBe(2);
		expect(after.diagnostics.effects.check.inspections).toBe(1);
		expect(after.diagnostics.effects.initialize).toEqual({ inspections: 4, claims: 2 });
		expect(after.discovery.lastComplete).toBeGreaterThan(before.discovery.lastComplete!);
		expect(Date.now() - deletedAt).toBeLessThan(5000);
		await stopProbes();
		console.log(
			"discovery scheduling evidence",
			JSON.stringify({
				seed: harness.runId,
				excluded: 10000,
				totalBeforeDeletion: before.total,
				deletionMs: Date.now() - deletedAt,
				...after.diagnostics,
			}),
		);
	} finally {
		probing = false;
		release();

		for (const { id, host } of native) {
			const attachment = storage.getNativeAttachment(`codex:${id}`);

			if (attachment) await closeRegistration(readRegistration(attachment.connection.registration)).catch(() => {});
			host.close();
		}

		await sql`DELETE FROM agent_profile WHERE username LIKE ${`${prefix}%`}`;
	}
}
