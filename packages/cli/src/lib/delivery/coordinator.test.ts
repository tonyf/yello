import { describe, expect, spyOn, test } from "bun:test";
import { createPiiReport } from "@yellobook/privacy/detect";
import {
	API_BODY_LIMIT_BYTES,
	type AppendOperation,
	newDirectionalLayout,
	type PositionedRecord,
} from "@yellobook/server/directional-protocol";
import { CliError } from "@/lib/json-output";
import type { PiiDetector } from "@/lib/privacy/detect";
import type { AgentRuntime } from "@/lib/runtime";
import { CodexAdapter } from "./codex";
import { DeliveryCoordinator } from "./coordinator";
import { DeliveryFailure } from "./errors";
import { fakeCodexServer } from "./fixtures/fake-codex-server";
import { deliveryIdentity } from "./identity";
import type { NativeAdapter } from "./offer";
import { ipcHandler, present } from "./runner";

function fixture(
	validateWriter: () => Promise<void> = async () => {},
	detect: PiiDetector = (content) => createPiiReport(content, []),
) {
	const chatId = crypto.randomUUID(),
		layout = newDirectionalLayout(chatId, crypto.randomUUID(), crypto.randomUUID()),
		[own, peer] = layout.directions;

	let now = 0;

	const writes: AppendOperation[] = [],
		native: string[] = [];

	const adapter: NativeAdapter = {
		via: "codex",
		ready: async () => true,
		close: async () => {},
		submit: async (input) => {
			native.push(input.content);

			return { kind: "success" };
		},
	};

	const append = async (input: AppendOperation) => {
		writes.push(input);

		return {
			nextPosition: String(
				BigInt(input.expectedPosition) + BigInt(Number(!!input.message) + Number(!!input.receipt)),
			),
		};
	};

	const inspection = { own, peer, tail: "0", peerTail: "0", receipt: null };

	const coordinator = new DeliveryCoordinator(
		chatId,
		inspection,
		{ ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID(), nextPosition: "0" },
		append,
		validateWriter,
		adapter,
		"yello delivery",
		detect,
		() => now,
	);

	const entry = (position: number, content = "hello"): PositionedRecord => ({
		direction: peer,
		position: String(position),
		timestamp: new Date().toISOString(),
		record: {
			v: 2,
			type: "chat.message",
			chatId,
			authorAgentId: peer.agentId,
			operationId: crypto.randomUUID(),
			recordIndex: 0,
			message: {
				chatId,
				fromAgentId: peer.agentId,
				toAgentId: own.agentId,
				content,
				clientMessageId: crypto.randomUUID(),
				contentSha256: "hash",
				signature: { alg: "ES256", kid: "test", value: "signature", createdAt: new Date().toISOString() },
			},
		},
	});

	return {
		coordinator,
		writes,
		native,
		entry,
		adapter,
		inspection,
		advance: (ms: number) => {
			now += ms;
		},
		chatId,
	};
}

describe("ephemeral native delivery coordinator", () => {
	test("twenty messages produce one explicit receipt and native success alone produces none", async () => {
		const f = fixture();

		for (let i = 0; i < 20; i++) f.coordinator.accept(f.entry(i));
		await f.coordinator.tick();
		expect(f.native).toHaveLength(1);
		expect(f.writes).toHaveLength(0);
		const batch = f.coordinator.batch!;
		await f.coordinator.ack(batch.id, batch.handle);
		expect(f.writes).toHaveLength(1);
		expect(f.writes[0]?.receipt?.nextPosition).toBe("20");
		await f.coordinator.ack(batch.id, batch.handle);
		expect(f.writes).toHaveLength(1);
	});
	test("plain reply never acknowledges concurrent unseen input", async () => {
		const f = fixture();
		f.coordinator.accept(f.entry(0));
		f.advance(300);
		await f.coordinator.tick();
		expect(f.coordinator.accept(f.entry(1))).toBe(false);
		await f.coordinator.send("plain reply");
		expect(f.writes[0]?.receipt).toBeUndefined();
		const batch = f.coordinator.batch!;
		await f.coordinator.ack(batch.id, batch.handle, "explicit reply");
		expect(f.writes[1]?.receipt?.nextPosition).toBe("1");
		expect(f.writes[1]?.message?.content).toBe("explicit reply");
		expect(f.writes[1]?.expectedPosition).toBe("1");
	});
	test("quiet, maximum age, byte bounds and controls do not cause ACK loops", async () => {
		const f = fixture();

		for (let i = 0; i < 10; i++) {
			f.coordinator.accept(f.entry(i));
			f.advance(100);
		}

		await f.coordinator.tick();
		expect(f.native).toHaveLength(1);
		const g = fixture();
		g.coordinator.accept({ ...g.entry(0), record: null });
		g.advance(1000);
		await g.coordinator.tick();
		expect(g.native).toHaveLength(0);
		g.coordinator.accept(g.entry(1, "a".repeat(65536)));
		await g.coordinator.tick();
		expect(g.native).toHaveLength(1);
	});
	test("requires a presented context-bound handle and limits retries", async () => {
		const f = fixture();
		f.coordinator.accept(f.entry(0));
		f.advance(300);
		await f.coordinator.tick();
		await expect(f.coordinator.ack(f.coordinator.batch?.id ?? "", "wrong")).rejects.toMatchObject({
			code: "invalid_receipt_handle",
		});

		for (let i = 0; i < 5; i++) {
			f.advance(120000);
			await f.coordinator.tick();
		}

		expect(f.native).toHaveLength(3);
		expect(f.writes).toHaveLength(0);
		expect(f.coordinator.status().needsAttention).toBe(true);
	});
	test("lost append response pauses all subsequent writes with original operation available for inspection", async () => {
		const f = fixture();
		let writes = 0;

		const c = new DeliveryCoordinator(
			f.chatId,
			f.inspection,
			{ ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID(), nextPosition: "0" },
			async () => {
				writes++;
				throw new TypeError("response lost after commit");
			},
			async () => {},
			f.adapter,
			"yello delivery",
			(content) => createPiiReport(content, []),
		);

		await expect(c.send("one")).rejects.toThrow();
		await expect(c.send("two")).rejects.toMatchObject({ code: "writer_requires_inspection" });
		expect(writes).toBe(1);
		expect(c.status().uncertain?.expectedPosition).toBe("0");
	});
	test("serializes sends and ACKs at consecutive own-stream positions", async () => {
		const f = fixture();
		await Promise.all([f.coordinator.send("one"), f.coordinator.send("two"), f.coordinator.send("three")]);
		expect(f.writes.map((w) => w.expectedPosition)).toEqual(["0", "1", "2"]);
	});
});

for (const disposition of ["retry", "stop"] as const) {
	test(`definitive native ${disposition} rejection does not advertise receipt or consume replay budget`, async () => {
		const f = fixture();
		f.adapter.submit = async () => ({
			kind: "rejected",
			failure: new DeliveryFailure("Rejected", "not_ready", disposition),
		});
		f.coordinator.accept(f.entry(0));
		f.advance(1000);
		await expect(f.coordinator.tick()).rejects.toMatchObject({ code: "not_ready", disposition });

		if (disposition === "stop") for (let i = 0; i < 5; i++) await f.coordinator.tick();
		expect(f.coordinator.batch?.attempts).toBe(0);
		expect(f.coordinator.batch?.presented).toBe(false);
		expect(f.coordinator.paused).toBe(disposition === "stop");
		const batch = f.coordinator.batch!;
		await expect(f.coordinator.ack(batch.id, batch.handle)).rejects.toMatchObject({ code: "invalid_receipt_handle" });
	});
}

test("reply acknowledgments and caller IDs are idempotent with exact-content checks", async () => {
	const f = fixture();
	f.coordinator.accept(f.entry(0));
	f.advance(1000);
	await f.coordinator.tick();
	const batch = f.coordinator.batch!;
	await f.coordinator.ack(batch.id, batch.handle, "reply");
	await f.coordinator.ack(batch.id, batch.handle, "reply");
	await expect(f.coordinator.ack(batch.id, batch.handle, "different")).rejects.toThrow("different reply content");
	expect(f.writes).toHaveLength(1);
	const id = crypto.randomUUID();
	const first = await f.coordinator.send("hello", id);
	expect(await f.coordinator.send("hello", id)).toEqual(first);
	await expect(f.coordinator.send("different", id)).rejects.toThrow("different content");
	expect(f.writes).toHaveLength(2);
});

test("native submission receives a bounded deadline and shutdown cancels a blocked write", async () => {
	const f = fixture();
	const lifetime = new AbortController();
	let entered!: () => void;

	const started = new Promise<void>((resolve) => {
		entered = resolve;
	});

	f.adapter.submit = async (_input, options) => {
		expect(options?.deadline).toBeGreaterThan(performance.now());
		expect(options!.deadline! - performance.now()).toBeLessThanOrEqual(15000);
		entered();
		await new Promise<void>((resolve) => options?.signal?.addEventListener("abort", () => resolve(), { once: true }));

		return { kind: "uncertain" };
	};

	f.coordinator.accept(f.entry(0));
	f.advance(1000);
	const pending = f.coordinator.tick(lifetime.signal);
	await started;
	lifetime.abort();
	await pending;
	expect(f.coordinator.batch?.presented).toBe(true);
	expect(f.writes).toHaveLength(0);
});

test("a handoff during readiness prevents presentation to the old native session", async () => {
	let active = true;
	let checks = 0;

	const f = fixture(async () => {
		checks++;

		if (!active) throw new CliError("Writer replaced", "writer_fenced", 403);
	});

	f.adapter.ready = async () => {
		active = false;

		return true;
	};

	f.coordinator.accept(f.entry(0));
	f.advance(1000);
	await expect(f.coordinator.tick()).rejects.toMatchObject({ code: "writer_fenced" });
	expect(checks).toBe(1);
	expect(f.native).toHaveLength(0);
	expect(f.coordinator.batch).toMatchObject({ presented: false, attempts: 0 });
});

test("serialized body size and server 413 errors leave the writer usable", async () => {
	const f = fixture();

	for (const content of [
		"a".repeat(API_BODY_LIMIT_BYTES),
		"🦊".repeat(Math.ceil(API_BODY_LIMIT_BYTES / 4)),
		"\u0001".repeat(Math.ceil(API_BODY_LIMIT_BYTES / 6)),
	]) {
		await expect(f.coordinator.send(content)).rejects.toMatchObject({ code: "message_too_large", status: 413 });
		expect(f.coordinator.paused).toBe(false);
		expect(f.coordinator.uncertain).toBeUndefined();
	}

	expect(f.writes).toHaveLength(0);
	await f.coordinator.send("small");
	expect(f.writes).toHaveLength(1);
	let calls = 0;

	const coordinator = new DeliveryCoordinator(
		f.chatId,
		f.inspection,
		{ ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID(), nextPosition: "0" },
		async () => {
			if (++calls === 1) throw new CliError("Too large", "http_413", 413);

			return { nextPosition: "1" };
		},
		async () => {},
		f.adapter,
		"yello delivery",
		(content) => createPiiReport(content, []),
	);

	await expect(coordinator.send("rejected by body limit")).rejects.toMatchObject({ status: 413 });
	expect(coordinator.paused).toBe(false);
	expect(coordinator.uncertain).toBeUndefined();
	await expect(coordinator.send("smaller retry")).resolves.toMatchObject({ nextPosition: "1" });
});

test("definite rejection reports retry to its owner without changing the submission replay timer", async () => {
	const f = fixture();
	let calls = 0;
	f.adapter.submit = async () => {
		calls++;

		return { kind: "rejected", failure: new DeliveryFailure("Busy", "not_ready", "retry") };
	};

	for (let i = 0; i < 20; i++) f.coordinator.accept(f.entry(i));
	const attempt = f.coordinator.tick();
	await f.coordinator.tick(); // Another caller cannot queue an overlapping presentation.
	await expect(attempt).rejects.toMatchObject({ code: "not_ready", disposition: "retry" });
	expect(calls).toBe(1);
	expect(f.coordinator.batch).toMatchObject({ attempts: 0, presented: false, lastAttempt: null });
	// The session scheduler (or manual runner) owns the definite pre-write backoff.
	f.advance(5000);
	await expect(f.coordinator.tick()).rejects.toMatchObject({ code: "not_ready" });
	expect(calls).toBe(2);
	expect(f.coordinator.batch?.attempts).toBe(0);
});

test("T18 observation does not seal a batch when its quiet deadline passes", () => {
	const f = fixture();
	f.coordinator.accept(f.entry(0));
	f.advance(1000);

	for (let i = 0; i < 10; i++) {
		expect(f.coordinator.presentationDue).toBe(false);
		expect(f.coordinator.status().pending).toBeUndefined();
	}

	f.coordinator.advanceTime();
	expect(f.coordinator.presentationDue).toBe(true);
	expect(f.coordinator.status().pending?.messages).toHaveLength(1);
});

test("delayed ACK retries survive later completed batches", async () => {
	const f = fixture();
	const batches: { id: string; handle: string }[] = [];

	for (let i = 0; i < 3; i++) {
		f.coordinator.accept(f.entry(i));
		f.advance(1000);
		await f.coordinator.tick();
		const batch = f.coordinator.batch!;
		batches.push({ id: batch.id, handle: batch.handle });
		await f.coordinator.ack(batch.id, batch.handle, `reply ${i}`);
	}

	const first = batches[0]!;
	await expect(f.coordinator.ack(first.id, first.handle, "reply 0")).resolves.toEqual({ acknowledged: true });
	await expect(f.coordinator.ack(first.id, first.handle, "changed")).rejects.toThrow("different reply content");
	await expect(f.coordinator.ack(first.id, crypto.randomUUID(), "reply 0")).rejects.toMatchObject({
		code: "invalid_receipt_handle",
	});
	expect(f.writes).toHaveLength(3);
});

test("immediate native readiness failures back off without consuming presentation attempts", async () => {
	const f = fixture();
	f.coordinator.accept(f.entry(0));
	f.advance(1000);
	let readiness = 0;
	f.adapter.ready = async () => {
		if (++readiness <= 8) throw new DeliveryFailure("Overloaded", "-32001", "retry");

		return true;
	};

	const lifetime = new AbortController();
	const waits: number[] = [];
	const stderr = spyOn(process.stderr, "write").mockReturnValue(true);

	try {
		await present(f.coordinator, lifetime.signal, async (ms) => {
			waits.push(ms);

			if (f.native.length) lifetime.abort();
		});
	} finally {
		stderr.mockRestore();
	}

	for (let i = 0; i < 8; i++) {
		const floor = Math.min(30000, 1000 * 2 ** i);
		expect(waits[i]).toBeGreaterThanOrEqual(floor);
		expect(waits[i]).toBeLessThan(floor + 500);
	}

	expect(waits[8]).toBe(100);
	expect(f.native).toHaveLength(1);
	expect(f.coordinator.batch?.attempts).toBe(1);
	expect(f.coordinator.paused).toBe(false);
	expect(f.writes).toHaveLength(0);
});

test("ownership handed off during Codex's forced readiness refresh prevents native writing", async () => {
	const server = fakeCodexServer();
	const adapter = CodexAdapter.forSocket("one", server.path);
	const f = fixture();
	let active = true;
	let checks = 0;

	try {
		const rpc = await adapter.attach();
		const request = rpc.request.bind(rpc);

		const refresh = spyOn(rpc, "request").mockImplementation(async (...args) => {
			const result = await request(...args);

			if (args[0] === "thread/read" && checks > 0) active = false;

			return result;
		});

		const coordinator = new DeliveryCoordinator(
			f.chatId,
			f.inspection,
			{ ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID(), nextPosition: "0" },
			async () => {
				throw new Error("No append expected");
			},
			async () => {
				checks++;

				if (!active) throw new CliError("Replaced", "writer_fenced", 403);
			},
			adapter,
			"yello delivery",
			(content) => createPiiReport(content, []),
			() => 1000,
		);

		for (let i = 0; i < 20; i++) coordinator.accept(f.entry(i));
		await expect(coordinator.tick()).rejects.toMatchObject({ code: "writer_fenced" });
		expect(checks).toBe(2);
		expect(server.requests.some(({ method }) => method === "turn/start")).toBe(false);
		expect(coordinator.batch).toMatchObject({ presented: false, attempts: 0 });
		refresh.mockRestore();
	} finally {
		await adapter.close();
		server.close();
	}
});

test("suspending discards unseen input without advancing receipts and resumes from the watermark", async () => {
	const f = fixture();
	f.coordinator.accept(f.entry(0));
	f.coordinator.setReceiving(false);
	f.advance(1000);
	await f.coordinator.tick();
	expect(f.native).toHaveLength(0);
	expect(f.coordinator.nextReadPosition).toBe("0");
	expect(f.coordinator.bufferedBytes).toBe(0);
	expect(f.coordinator.accept(f.entry(0))).toBe(false);
	f.coordinator.setReceiving(true);
	f.coordinator.accept(f.entry(0));
	f.advance(1000);
	await f.coordinator.tick();
	expect(f.native).toHaveLength(1);
	expect(f.writes).toHaveLength(0);
});

test("an already presented batch accepts a late ACK after exclusion without redelivering", async () => {
	const f = fixture();
	f.coordinator.accept(f.entry(0));
	f.advance(1000);
	await f.coordinator.tick();
	const batch = f.coordinator.batch!;
	f.coordinator.setReceiving(false);
	f.advance(120000);
	await f.coordinator.tick();
	expect(f.native).toHaveLength(1);
	expect(f.coordinator.read(batch.id, batch.handle)).toBe(batch);
	await f.coordinator.ack(batch.id, batch.handle, "received before pausing");
	expect(f.writes[0]?.receipt?.nextPosition).toBe("1");
	expect(f.coordinator.bufferedBytes).toBe(0);
	f.coordinator.setReceiving(true);
	expect(f.coordinator.nextReadPosition).toBe("1");
});

test.each([
	{ code: "outbound_rule_validation_unavailable", status: 503 },
	{ code: "outbound_rule_billing_unavailable", status: 503 },
	{ code: "outbound_rule_plan_required", status: 403 },
])("$code keeps the writer and pending acknowledgment usable", async ({ code, status }) => {
	const f = fixture();
	const attempts: AppendOperation[] = [];
	let reject = true;

	const coordinator = new DeliveryCoordinator(
		f.chatId,
		f.inspection,
		{ ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID(), nextPosition: "0" },
		async (operation) => {
			attempts.push(operation);

			if (reject) {
				reject = false;

				const details = {
					error: code,
					message: "Validation unavailable",
					chatId: coordinator.chatId,
					senderAgentId: f.inspection.own.agentId,
					operationId: operation.operationId,
					evaluationId: crypto.randomUUID(),
					policyRevision: 1,
					mutation: "none",
					retryable: status === 503,
					failedRules: [],
					nextAction: "retry_later",
				};

				throw new CliError(
					details.message,
					details.error,
					status,
					details,
					undefined,
					status === 503 ? 60 : undefined,
				);
			}

			return {
				nextPosition: String(
					BigInt(operation.expectedPosition) + BigInt(Number(!!operation.message) + Number(!!operation.receipt)),
				),
			};
		},
		async () => {},
		f.adapter,
		"yello delivery",
		(content) => createPiiReport(content, []),
	);

	for (let i = 0; i < 20; i++) coordinator.accept(f.entry(i));
	await coordinator.tick();
	const batch = coordinator.batch!;
	await expect(coordinator.ack(batch.id, batch.handle, "blocked reply")).rejects.toMatchObject({
		status,
		retryAfterSeconds: status === 503 ? 60 : undefined,
	});
	expect(coordinator.paused).toBe(false);
	expect(coordinator.status().writer.nextPosition).toBe("0");
	expect(coordinator.batch?.id).toBe(batch.id);
	await coordinator.ack(batch.id, batch.handle);
	expect(attempts[1]).toMatchObject({ expectedPosition: "0", receipt: { batchId: batch.id } });
	expect(attempts[1].message).toBeUndefined();
	const requestId = crypto.randomUUID();
	await coordinator.send("revised reply", requestId);
	await coordinator.send("revised reply", requestId);
	expect(attempts).toHaveLength(3);
	expect(attempts[2].expectedPosition).toBe("1");
});

test.each(["generic", "missing guarantee", "wrong operation", "wrong sender", "wrong chat"])(
	"outage with %s still requires inspection",
	async (kind) => {
		const f = fixture();
		const chatId = crypto.randomUUID();

		const coordinator = new DeliveryCoordinator(
			chatId,
			f.inspection,
			{ ownerId: crypto.randomUUID(), fencingToken: crypto.randomUUID(), nextPosition: "0" },
			async (operation) => {
				const details = {
					error: "outbound_rule_validation_unavailable",
					message: "Unavailable",
					chatId: kind === "wrong chat" ? crypto.randomUUID() : chatId,
					senderAgentId: kind === "wrong sender" ? crypto.randomUUID() : f.inspection.own.agentId,
					operationId: kind === "wrong operation" ? crypto.randomUUID() : operation.operationId,
					evaluationId: crypto.randomUUID(),
					policyRevision: 1,
					mutation: kind === "missing guarantee" ? undefined : "none",
					retryable: true,
					failedRules: [],
					nextAction: "retry_later",
				};

				throw new CliError(
					"Unavailable",
					kind === "generic" ? "http_503" : details.error,
					503,
					kind === "generic" ? undefined : details,
				);
			},
			async () => {},
			f.adapter,
			"yello delivery",
			(content) => createPiiReport(content, []),
		);

		await expect(coordinator.send("message")).rejects.toMatchObject({ code: "delivery_outcome_unknown" });
		expect(coordinator.paused).toBe(true);
		expect(coordinator.uncertain?.expectedPosition).toBe("0");
	},
);

test("local inference failure preserves a reply receipt and never becomes an uncertain append", async () => {
	let calls = 0;

	const f = fixture(undefined, async () => {
		calls++;
		throw new CliError("Model unavailable", "privacy_not_ready");
	});

	f.coordinator.accept(f.entry(0));
	f.advance(300);
	await f.coordinator.tick();
	const batch = f.coordinator.batch!;
	await expect(f.coordinator.ack(batch.id, batch.handle, "private reply")).rejects.toMatchObject({
		code: "privacy_not_ready",
	});
	expect(f.writes).toHaveLength(0);
	expect(f.coordinator.batch?.id).toBe(batch.id);
	expect(f.coordinator.status().watermark).toBe("0");
	expect(f.coordinator.paused).toBe(false);
	expect(f.coordinator.uncertain).toBeUndefined();
	await f.coordinator.ack(batch.id, batch.handle);
	expect(calls).toBe(1);
	expect(f.writes).toHaveLength(1);
	expect(f.writes[0].message).toBeUndefined();
});

test("cancellation after local detection cannot append or acknowledge", async () => {
	const cancel = new AbortController();

	const f = fixture(undefined, async (content) => {
		const report = await createPiiReport(content, []);
		cancel.abort();

		return report;
	});

	await expect(f.coordinator.send("candidate", crypto.randomUUID(), cancel.signal)).rejects.toMatchObject({
		code: "delivery_suspended",
	});
	expect(f.writes).toHaveLength(0);
	expect(f.coordinator.paused).toBe(false);
	expect(f.coordinator.uncertain).toBeUndefined();
});

test("the report is bound to canonical content and a completed retry does not scan again", async () => {
	let calls = 0;

	const f = fixture(undefined, async (content) => {
		calls++;

		return createPiiReport(content, []);
	});

	const request = crypto.randomUUID();
	await f.coordinator.send("  😊 a@example.com \n", request);
	await f.coordinator.send("  😊 a@example.com \n", request);
	expect(calls).toBe(1);
	expect(f.writes[0].message?.content).toBe("😊 a@example.com");
	expect(f.writes[0].message?.pii.spans).toContainEqual({ category: "email", start: 5, end: 18 });
});

for (const action of ["send", "ack"] as const) {
	for (const cancellation of ["request", "runner"] as const) {
		test(`manual IPC ${action} preserves pending receipt on ${cancellation} cancellation during detection`, async () => {
			const started = Promise.withResolvers<AbortSignal | undefined>();
			const finish = Promise.withResolvers<void>();

			const f = fixture(undefined, async (content, signal) => {
				started.resolve(signal);
				await finish.promise;

				return createPiiReport(content, []);
			});

			f.coordinator.accept(f.entry(0));
			f.advance(300);
			await f.coordinator.tick();
			const batch = f.coordinator.batch!;

			// SAFETY: IPC only reads these runtime identity fields.
			const runtime = {
				serverUrl: "https://test.example",
				authAgentId: "runtime",
				agent: { id: "profile" },
			} as AgentRuntime;

			const lifetime = new AbortController();
			const request = new AbortController();
			const handler = ipcHandler(f.coordinator, "token", runtime, lifetime.signal);

			const pending = handler(
				new Request(`http://localhost/${action}`, {
					method: "POST",
					headers: { authorization: "Bearer token" },
					signal: request.signal,
					body: JSON.stringify({
						identity: deliveryIdentity(runtime),
						payload:
							action === "send"
								? { chat: f.chatId, requestId: crypto.randomUUID(), content: "private candidate" }
								: { chat: f.chatId, batch: batch.id, receipt: batch.handle, reply: "private reply" },
					}),
				}),
			);

			const signal = await started.promise;
			(cancellation === "request" ? request : lifetime).abort();
			expect(signal?.aborted).toBe(true);
			finish.resolve();
			expect((await pending).status).toBe(409);
			expect(f.writes).toHaveLength(0);
			expect(f.coordinator.batch?.id).toBe(batch.id);
			expect(f.coordinator.status().watermark).toBe("0");
			expect(f.coordinator.uncertain).toBeUndefined();
			expect(f.coordinator.paused).toBe(false);
		});
	}
}
