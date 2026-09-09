import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { type ActionOptions, DeliveryActions } from "./actions";
import type { StreamClient } from "./client";
import { MAX_ERROR_BODY_BYTES } from "./constants";
import { DeliveryFailure } from "./errors";
import {
	attempt,
	baseline,
	chatId,
	deadline,
	enqueue,
	fences,
	fixture,
	generation,
	identityId,
	runtimeId,
	selected,
	selector,
	transition,
} from "./fixtures/journal";
import { fakeFetch } from "./fixtures/stream-scenarios";

function setup() {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	const offered = f.journal.reserve({ receiverId: r.id, fences: a, via: "hook" }, Date.now(), deadline());
	if (!offered) throw new Error("Expected offer");
	const record = {
		chatId,
		clientMessageId: "message-0",
		fromAgentId: runtimeId,
		toAgentId: identityId,
		content: "Hello",
		contentSha256: "hash",
		signature: { kid: "key", alg: "ES256", value: "sig", createdAt: generation },
	};
	const handshakes: unknown[] = [];
	const client: StreamClient = {
		subscribe() {
			throw new Error("Actions must use handshake");
		},
		async handshake(request) {
			handshakes.push(request);
			return { hello: { type: "hello", identityId, runtimeId }, sources: [{ chatId, generation, position: "1" }] };
		},
	};
	const options: ActionOptions = {
		client,
		credentials: async () => "test-token",
		fetcher: fakeFetch(() => Response.json({ data: [{ seqNum: 0, body: JSON.stringify(record) }], tail: 1 })),
	};
	return { ...f, r, a, record, handshakes, options, selector: selector(r, offered.batchId) };
}

test("read decodes with parseChatRecord and normalizes seqNum to the reference position", async () => {
	const f = setup();
	const result = await new DeliveryActions(f.journal, f.options).read(f.selector);
	expect(result).toEqual({
		batchId: f.selector.batchId,
		receiverId: f.r.id,
		chatId,
		generation,
		redelivery: false,
		messages: [
			{ position: "0", messageId: "message-0", fromAgentId: runtimeId, createdAt: generation, body: "Hello" },
		],
	});
	expect(f.handshakes).toHaveLength(2);
});

for (const field of ["chatId", "clientMessageId", "fromAgentId", "toAgentId"] as const) {
	test(`read discards a record with non-matching ${field}`, async () => {
		const f = setup();
		f.record[field] = "different";
		const result = await new DeliveryActions(f.journal, f.options).read(f.selector);
		expect(result.messages[0]).toMatchObject({ body: null, reason: "body_unavailable" });
	});
}
for (const [name, records] of [
	["absent", []],
	["invalid", [{ seqNum: 0, body: "{" }]],
	[
		"control",
		[
			{
				seqNum: 0,
				body: JSON.stringify({
					v: 1,
					type: "chat.control",
					event: "policy.updated",
					chatId,
					senderAgentId: runtimeId,
					refId: null,
					createdAt: generation,
				}),
			},
		],
	],
	["unsafe sequence", [{ seqNum: Number.MAX_SAFE_INTEGER + 1, body: "{}" }]],
	["negative sequence", [{ seqNum: -1, body: "{}" }]],
	["string sequence", [{ seqNum: "0", body: "{}" }]],
] as const) {
	test(`read reports body_unavailable for ${name} records`, async () => {
		const f = setup();
		f.options.fetcher = fakeFetch(() => Response.json({ data: records }));
		expect((await new DeliveryActions(f.journal, f.options).read(f.selector)).messages[0]).toMatchObject({
			body: null,
			reason: "body_unavailable",
		});
	});
}

test("read discards timestamps and positions that do not match the reference", async () => {
	const f = setup();
	f.record.signature.createdAt = "2027-01-01";
	expect((await new DeliveryActions(f.journal, f.options).read(f.selector)).messages[0]?.body).toBeNull();
	f.record.signature.createdAt = generation;
	f.options.fetcher = fakeFetch(() => Response.json({ data: [{ seqNum: 1, body: JSON.stringify(f.record) }] }));
	expect((await new DeliveryActions(f.journal, f.options).read(f.selector)).messages[0]?.body).toBeNull();
});

test("read re-checks source generation after fetching and returns no body on source_changed", async () => {
	const f = setup();
	let calls = 0;
	f.options.client = {
		subscribe() {
			throw new Error("Unexpected stream");
		},
		async handshake() {
			calls++;
			return {
				hello: { type: "hello", identityId, runtimeId },
				sources: [{ chatId, generation: calls === 1 ? generation : "changed", position: "1" }],
			};
		},
	};
	await expect(new DeliveryActions(f.journal, f.options).read(f.selector)).rejects.toMatchObject({
		code: "source_changed",
	});
	expect(calls).toBe(2);
});

test("read returns assignment_changed with no bodies when lifecycle changes during GET", async () => {
	const f = setup();
	f.options.fetcher = fakeFetch(() => {
		f.journal.enter(f.r.context_key, transition(f.journal, f.r, "preference", { preference: "paused" }), deadline());
		return Response.json({ data: [{ seqNum: 0, body: JSON.stringify(f.record) }] });
	});
	await expect(new DeliveryActions(f.journal, f.options).read(f.selector)).rejects.toMatchObject({
		code: "assignment_changed",
	});
});

test("read re-checks binding after network waits", async () => {
	const f = setup();
	let live = true;
	f.options.verify = () => {
		if (!live) throw new DeliveryFailure("Changed", "binding_changed", "stop");
	};
	f.options.fetcher = fakeFetch(() => {
		live = false;
		return Response.json({ data: [] });
	});
	await expect(new DeliveryActions(f.journal, f.options).read(f.selector)).rejects.toMatchObject({
		code: "assignment_changed",
	});
});

test("duplicate ack returns advanced false after inbox deletion", () => {
	const f = setup();
	const actions = new DeliveryActions(f.journal);
	expect(actions.ack(f.selector)).toEqual({ batchId: f.selector.batchId, advanced: true });
	expect(actions.ack(f.selector)).toEqual({ batchId: f.selector.batchId, advanced: false });
});

test("ack during reply is refused and the owner token is released on success", async () => {
	const f = setup();
	const entered = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<Response>();
	f.options.fetcher = fakeFetch(() => {
		entered.resolve();
		return gate.promise;
	});
	const actions = new DeliveryActions(f.journal, f.options);
	const reply = actions.reply(f.selector, "Reply");
	await entered.promise;
	expect(() => actions.ack(f.selector)).toThrow(expect.objectContaining({ code: "reply_in_progress" }));
	gate.resolve(Response.json({ message: { clientMessageId: "server-id" }, duplicate: false }));
	const result = await reply;
	expect(result).toEqual({
		batchId: f.selector.batchId,
		messageId: "server-id",
		duplicate: false,
		clientMessageId: createHash("sha256")
			.update(JSON.stringify(["yello.reply.v3", identityId, chatId, generation, "0", "Reply"]))
			.digest("hex"),
	});
	expect(actions.ack(f.selector).advanced).toBe(true);
});

for (const [name, status, error, expected] of [
	["409", 409, "client_message_id_conflict", "reply_conflict"],
	["permission", 403, "permission_required", "permission_required"],
	["authentication", 401, "delivery_unauthorized", "delivery_unauthorized"],
] as const) {
	test(`reply preserves ${name} errors and releases reply_lock`, async () => {
		const f = setup();
		const details = { error, message: "Request rejected", permissionRequestId: "request" };
		f.options.fetcher = fakeFetch(() => Response.json(details, { status }));
		const actions = new DeliveryActions(f.journal, f.options);
		await expect(actions.reply(f.selector, "Reply")).rejects.toMatchObject({ code: expected, details });
		expect(actions.ack(f.selector).advanced).toBe(true);
	});
}

test("reply lock is released when credentials fail", async () => {
	const f = setup();
	f.options.credentials = async () => {
		throw new DeliveryFailure("No credentials", "delivery_unauthorized", "stop");
	};
	const actions = new DeliveryActions(f.journal, f.options);
	await expect(actions.reply(f.selector, "Reply")).rejects.toMatchObject({ code: "delivery_unauthorized" });
	expect(actions.ack(f.selector).advanced).toBe(true);
});

test("reply lock is released when a handshake fails", async () => {
	const f = setup();
	f.options.client = {
		subscribe() {
			throw new Error("Unexpected");
		},
		async handshake() {
			throw new DeliveryFailure("Missing", "source_missing", "stop");
		},
	};
	const actions = new DeliveryActions(f.journal, f.options);
	await expect(actions.reply(f.selector, "Reply")).rejects.toMatchObject({ code: "source_missing" });
	expect(actions.ack(f.selector).advanced).toBe(true);
});

test("reply cancellation releases its lock even when credentials are blocked", async () => {
	const f = setup();
	const abort = new AbortController();
	const entered = Promise.withResolvers<void>();
	f.options.signal = abort.signal;
	f.options.credentials = () => {
		entered.resolve();
		return new Promise(() => {});
	};
	const reply = new DeliveryActions(f.journal, f.options).reply(f.selector, "Reply");
	await entered.promise;
	abort.abort();
	await expect(reply).rejects.toMatchObject({ code: "delivery_disconnected" });
	expect(new DeliveryActions(f.journal).ack(f.selector).advanced).toBe(true);
});

test("reply key is independent of receiver and batch identifiers", async () => {
	const results = [];
	for (let i = 0; i < 2; i++) {
		const f = setup();
		f.options.fetcher = fakeFetch(() =>
			Response.json({ message: { clientMessageId: "server-id" }, duplicate: Boolean(i) }),
		);
		results.push(await new DeliveryActions(f.journal, f.options).reply(f.selector, "Same content"));
	}
	expect(results[0]?.clientMessageId).toBe(results[1]?.clientMessageId);
	expect(results.map((value) => value.duplicate)).toEqual([false, true]);
});

for (const [status, code, expected] of [
	[403, "permission_required", "permission_required"],
	[401, "delivery_unauthorized", "delivery_unauthorized"],
	[409, "client_message_id_conflict", "reply_conflict"],
] as const) {
	test(`HTTP ${status} retains its code and details across a concurrent transition`, async () => {
		const f = setup();
		f.options.fetcher = fakeFetch(() => {
			f.journal.enter(
				f.r.context_key,
				transition(f.journal, f.r, "preference", { preference: "paused" }),
				deadline(),
			);
			return Response.json({ error: code, message: 42, permissionRequestId: "request" }, { status });
		});
		await expect(new DeliveryActions(f.journal, f.options).reply(f.selector, "Reply")).rejects.toMatchObject({
			code: expected,
			details: { error: code, permissionRequestId: "request" },
		});
		expect(f.raw.query("SELECT * FROM reply_lock").all()).toEqual([]);
	});
}

for (const status of [200, 503]) {
	test(`response body transport failure at HTTP ${status} is not body_unavailable`, async () => {
		const f = setup();
		f.options.fetcher = fakeFetch(
			() =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.error(new Error("Socket lost"));
						},
					}),
					{ status },
				),
		);
		await expect(new DeliveryActions(f.journal, f.options).read(f.selector)).rejects.toMatchObject({
			code: "delivery_unavailable",
		});
	});
}

test("action error bodies are byte bounded and cancel the reader", async () => {
	const f = setup();
	let cancelled = false;
	f.options.fetcher = fakeFetch(
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new Uint8Array(MAX_ERROR_BODY_BYTES + 1));
					},
					cancel() {
						cancelled = true;
					},
				}),
				{ status: 503 },
			),
	);
	await expect(new DeliveryActions(f.journal, f.options).reply(f.selector, "Reply")).rejects.toMatchObject({
		code: "stream_frame_too_large",
	});
	expect(cancelled).toBe(true);
	expect(f.raw.query("SELECT * FROM reply_lock").all()).toEqual([]);
});

for (const failure of ["transport", "malformed success", "post-POST fence", "receiver load", "finish"]) {
	test(`reply lock is released after ${failure} failure`, async () => {
		const f = setup();
		f.options.fetcher = fakeFetch(() => {
			if (failure === "transport") throw new Error("Socket lost");
			if (failure === "malformed success") return Response.json({});
			if (failure === "post-POST fence")
				f.journal.enter(
					f.r.context_key,
					transition(f.journal, f.r, "preference", { preference: "paused" }),
					deadline(),
				);
			return Response.json({ message: { clientMessageId: "id" }, duplicate: false });
		});
		const receiver = spyOn(f.journal, "receiver");
		const finish = spyOn(f.journal, "finishReply");
		if (failure === "receiver load")
			receiver.mockImplementationOnce(() => {
				throw new DeliveryFailure("Load failed", "journal_busy", "retry");
			});
		if (failure === "finish")
			finish.mockImplementationOnce(() => {
				throw new DeliveryFailure("Finish failed", "journal_busy", "retry");
			});
		try {
			await expect(new DeliveryActions(f.journal, f.options).reply(f.selector, "Reply")).rejects.toThrow();
			expect(f.raw.query("SELECT * FROM reply_lock").all()).toEqual([]);
		} finally {
			receiver.mockRestore();
			finish.mockRestore();
		}
	});
}

test("reply key survives explicit requeue and actual batch transfer", async () => {
	const f = setup();
	f.options.fetcher = fakeFetch(() => Response.json({ message: { clientMessageId: "id" }, duplicate: false }));
	const first = await new DeliveryActions(f.journal, f.options).reply(f.selector, "Same content");
	f.journal.failure(
		f.r.id,
		f.a,
		{
			code: "source_missing",
			message: "Recovery",
			subsystem: "ingest",
			endpointEpoch: f.r.endpoint_epoch,
			at: Date.now(),
		},
		true,
		deadline(),
	);
	f.journal.releaseEndpoint(f.r.endpoint_key, f.a.owner, deadline());
	const maintenance = f.journal.acquireEndpoint(
		f.r.id,
		f.r.assignment_revision,
		"maintenance",
		Date.now(),
		deadline(),
	);
	f.journal.resolve(f.selector, maintenance.owner, "retry", Date.now(), deadline());
	f.journal.releaseEndpoint(f.r.endpoint_key, maintenance.owner, deadline());
	const destination = selected(f.journal, "codex:destination");
	expect(
		f.journal.route(
			{ contextKey: f.r.context_key, revision: f.r.assignment_revision, chatId, to: destination.id },
			deadline(),
		).movedBatches,
	).toBe(1);
	const current = f.journal.receiver(destination.id, deadline());
	const offered = f.journal.reserve(
		{ receiverId: current.id, fences: fences(current), via: "hook" },
		Date.now(),
		deadline(),
	);
	if (!offered) throw new Error("No transferred offer");
	f.options.fetcher = fakeFetch(() => Response.json({ message: { clientMessageId: "id" }, duplicate: true }));
	const second = await new DeliveryActions(f.journal, f.options).reply(
		selector(current, offered.batchId),
		"Same content",
	);
	expect(second.clientMessageId).toBe(first.clientMessageId);
	expect(second.duplicate).toBe(true);
});

test("reply cleanup retries a transient journal failure using the original owner", async () => {
	const f = setup();
	f.options.credentials = async () => {
		throw new DeliveryFailure("No credentials", "delivery_unauthorized", "stop");
	};
	const release = spyOn(f.journal, "releaseReply");
	release.mockImplementationOnce(() => {
		throw new DeliveryFailure("Busy", "journal_busy", "retry");
	});
	try {
		await expect(new DeliveryActions(f.journal, f.options).reply(f.selector, "Reply")).rejects.toMatchObject({
			code: "delivery_unauthorized",
		});
		expect(release).toHaveBeenCalledTimes(2);
		expect(release.mock.calls[0]?.slice(0, 3)).toEqual(release.mock.calls[1]?.slice(0, 3));
		expect(f.raw.query("SELECT * FROM reply_lock").all()).toEqual([]);
	} finally {
		release.mockRestore();
	}
});

test("hook reply-lock encounter followed by successful reply and ack leaves no hook failure", async () => {
	const { turnBoundary } = await import("./turn-boundary");
	const { REOFFER_MS } = await import("./constants");
	const f = setup();
	f.raw.query("UPDATE inbox SET offer=json_set(offer,'$.at',?)").run(Date.now() - REOFFER_MS - 1);
	const sent = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<Response>();
	const actions = new DeliveryActions(f.journal, {
		...f.options,
		fetcher: fakeFetch(() => {
			sent.resolve();
			return finish.promise;
		}),
	});
	const reply = actions.reply(f.selector, "Reply");
	await sent.promise;
	try {
		expect(
			await turnBoundary(f.journal, "codex", { hook_event_name: "UserPromptSubmit", session_id: "one" }, deadline()),
		).toEqual({});
	} finally {
		finish.resolve(Response.json({ message: { clientMessageId: "reply" }, duplicate: false }));
	}
	await reply;
	f.journal.ack(f.selector, Date.now(), deadline());
	expect(f.journal.head(f.r.id, deadline())).toBeNull();
	expect(f.journal.receiver(f.r.id, deadline()).failure).toBeNull();
});
