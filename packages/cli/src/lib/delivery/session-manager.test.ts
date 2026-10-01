import { afterEach, expect, test } from "bun:test";
import { createPiiReport } from "@yellobook/privacy/detect";
import type { DiscoveryChat, DiscoveryEvent } from "@yellobook/server/chat-discovery";
import {
	newDirectionalLayout,
	type AppendOperation,
	type PositionedRecord,
} from "@yellobook/server/directional-protocol";
import { CliError } from "@/lib/json-output";
import { requestDelay } from "@/lib/request";
import { DeliveryFailure } from "./errors";
import { installInbox } from "./fixtures/inbox-fixture";
import type { NativeAdapter, NativePresentation } from "./offer";
import { SessionDeliveryManager, type SessionDeliveryOptions } from "./session-manager";
import { initialPreference, type DeliverySelection } from "./subscription";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanup.length) await cleanup.pop()?.();
});

async function until(predicate: () => boolean, timeout = 3500) {
	const deadline = Date.now() + timeout;

	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("Condition timed out");
		await Bun.sleep(10);
	}
}

// oxlint-disable-next-line complexity/complexity -- The fake API and native adapter intentionally share one isolated state and teardown scope.
function fixture(kind: "ephemeral" | "persistent" = "ephemeral", overrides: Partial<SessionDeliveryOptions> = {}) {
	const profileId = crypto.randomUUID(),
		contextKey = "codex:test";

	let preference = initialPreference({ contextKey, serverUrl: "https://test.example", profileId }, kind);

	const entries = new Map<string, PositionedRecord[]>(),
		chats: DiscoveryChat[] = [];

	const inspections = new Map<
		string,
		{
			own: PositionedRecord["direction"];
			peer: PositionedRecord["direction"];
			tail: string;
			peerTail: string;
			receipt: null;
			owner: { ownerId: string; context: string } | null;
		}
	>();

	const events: DiscoveryEvent[] = [],
		submissions: NativePresentation[] = [],
		claims: string[] = [],
		writes: Array<{ chat: string; input: AppendOperation }> = [];

	const reads: Array<{ chat: string; position: string }> = [],
		fatal: unknown[] = [];

	let activeReads = 0,
		maxReads = 0,
		activeNative = 0,
		maxNative = 0,
		pages = 0;

	const failures = new Map<string, Error>();

	const adapter: NativeAdapter = {
		via: "codex",
		ready: async () => true,
		close: async () => {},
		async submit(input, options) {
			activeNative++;
			maxNative = Math.max(maxNative, activeNative);

			try {
				await Bun.sleep(15);
				await options?.beforeWrite?.();

				if (input.kind !== "notice") submissions.push(input);

				return { kind: "success" };
			} finally {
				activeNative--;
			}
		},
	};

	const api = {
		detectPii: (content: string) => createPiiReport(content, []),
		async discoveryPage() {
			pages++;

			return { data: [...chats], cursor: null };
		},
		async *discoveryEvents(signal: AbortSignal) {
			yield { type: "ready" as const };

			while (!signal.aborted) {
				const event = events.shift();

				if (event) yield event;
				else await requestDelay(5, signal).catch(() => {});
			}
		},
		async inspectDelivery(chat: string) {
			if (failures.has(chat)) throw failures.get(chat);
			const value = inspections.get(chat);

			if (!value) throw new CliError("Missing", "chat_not_found", 404);

			return value;
		},
		async claimWriter(chat: string, input: { expectedPosition: string; ownerId: string; context: string }) {
			claims.push(chat);
			const inspection = inspections.get(chat)!;
			inspection.owner = { ownerId: input.ownerId, context: input.context };
			inspection.tail = String(BigInt(input.expectedPosition) + 1n);

			return { owner: { ownerId: input.ownerId, fencingToken: crypto.randomUUID() }, nextPosition: inspection.tail };
		},
		async checkWriter() {
			return {};
		},
		async appendOperation(chat: string, input: AppendOperation) {
			writes.push({ chat, input });

			return {
				nextPosition: String(
					BigInt(input.expectedPosition) + BigInt(Number(!!input.message) + Number(!!input.receipt)),
				),
			};
		},
		async *stream(chat: string, query: { position: string }, signal: AbortSignal) {
			reads.push({ chat, position: query.position });
			activeReads++;
			maxReads = Math.max(maxReads, activeReads);

			try {
				for (const entry of entries.get(chat) ?? [])
					if (BigInt(entry.position) >= BigInt(query.position)) yield { entry };
				await requestDelay(10000, signal).catch(() => {});
			} finally {
				activeReads--;
			}
		},
	} as unknown as SessionDeliveryOptions["api"];

	const manager = new SessionDeliveryManager({
		profileId,
		contextKey,
		api,
		adapter,
		preference: () => preference,
		assertCurrent() {},
		fatal: (error) => fatal.push(error),
		commandPrefix: "yello delivery",
		sweepMs: 100,
		readSliceMs: 40,
		...overrides,
	});

	cleanup.push(() => manager.close());

	function add(peerId = crypto.randomUUID(), discover = true) {
		const id = crypto.randomUUID();
		const directions = newDirectionalLayout(id, profileId, peerId).directions;

		const own = directions.find((direction) => direction.agentId === profileId)!,
			peer = directions.find((direction) => direction.agentId === peerId)!;

		const chat = { id, agentAId: profileId, agentBId: peerId, createdAt: new Date().toISOString(), participants: [] };

		if (discover) chats.push(chat);
		inspections.set(id, { own, peer, tail: "0", peerTail: "0", receipt: null, owner: null });
		entries.set(id, []);

		return chat;
	}

	function message(chat: DiscoveryChat, content = "hello") {
		const inspection = inspections.get(chat.id)!,
			list = entries.get(chat.id)!;

		list.push({
			direction: inspection.peer,
			position: String(list.length),
			timestamp: new Date().toISOString(),
			record: {
				v: 2,
				type: "chat.message",
				chatId: chat.id,
				authorAgentId: inspection.peer.agentId,
				operationId: crypto.randomUUID(),
				recordIndex: 0,
				message: {
					chatId: chat.id,
					fromAgentId: inspection.peer.agentId,
					toAgentId: profileId,
					content,
					clientMessageId: crypto.randomUUID(),
					contentSha256: "hash",
					signature: { alg: "ES256", kid: "test", value: "signature", createdAt: new Date().toISOString() },
				},
			},
		});
		inspection.peerTail = String(list.length);
	}

	function select(selection: DeliverySelection, paused = false) {
		preference = { ...preference, selection, paused, revision: crypto.randomUUID() };
		manager.refreshPreference();
	}

	function batch(chat: string) {
		const presentation = submissions.find((item) => item.kind === "message" && item.chatId === chat)!;

		if (presentation.kind === "notice") throw new Error("Expected batch");
		const receipt = /--receipt (\S+)/.exec(presentation.content)?.[1];

		if (!receipt) throw new Error("No receipt in submitted envelope");

		return { id: presentation.batchId, receipt };
	}

	return {
		manager,
		api,
		adapter,
		add,
		message,
		select,
		batch,
		claims,
		writes,
		reads,
		submissions,
		inspections,
		failures,
		events,
		chats,
		fatal,
		stats: () => ({ maxReads, maxNative, activeReads, pages }),
		preference: () => preference,
	};
}

test("ephemeral delivery finds existing and future chats including lost membership and activity hints", async () => {
	const f = fixture();
	const first = f.add();
	f.message(first);
	f.manager.start();
	await until(() => f.submissions.length === 1);
	const second = f.add();
	f.message(second, "first message before discovery");
	await until(() => f.submissions.length === 2);
	expect(f.claims).toEqual([first.id, second.id]);
	expect(f.writes).toEqual([]);
	const batch = f.batch(first.id);
	await f.manager.ack(first.id, batch.id, batch.receipt);
	f.message(first, "activity hint lost");
	await until(() => f.submissions.length === 3);
	expect(f.reads.some((read) => read.chat === first.id && read.position === "1")).toBe(true);
	expect(f.writes).toHaveLength(1);
	expect(f.stats().maxNative).toBe(1);
});

test("legacy runtimes without event authority keep delivering their existing chats", async () => {
	const f = fixture();
	const chat = f.add();

	f.api.inspectInbox = async () => {
		throw new CliError("Missing event capability", "http_403", 403);
	};

	f.message(chat);
	f.manager.start();
	await until(() => f.submissions.length === 1 || f.fatal.length > 0);
	expect(f.fatal).toEqual([]);
	expect(f.submissions).toMatchObject([{ kind: "message", chatId: chat.id }]);
	expect(f.manager.status().inbox.state).toBe("unsubscribed");
});

test.each(["missing", "revoked"] as const)("%s chat-discovery authority leaves event delivery active", async (mode) => {
	const f = fixture();
	const pushEvent = installInbox(f.api, f.manager.status().profileId);
	const page = f.api.discoveryPage.bind(f.api);
	let denied = mode === "missing";
	let pollDenied = false;
	let feedDenied = false;

	f.api.discoveryPage = async (cursor) => {
		if (!denied) return page(cursor);
		pollDenied = true;
		throw new CliError("Missing chats:list", "http_403", 403);
	};

	f.api.discoveryEvents = async function* (signal) {
		if (!denied) yield { type: "ready" as const };

		while (!signal.aborted) {
			if (denied) {
				feedDenied = true;
				throw new CliError("Missing chats:list", "http_403", 403);
			}

			await requestDelay(10, signal).catch(() => {});
		}
	};

	f.manager.start();

	if (mode === "revoked") {
		await until(() => f.manager.status().discovery.state === "ready");
		denied = true;
		f.select(f.preference().selection);
	}

	await until(() => (pollDenied && feedDenied) || f.fatal.length > 0);
	expect(f.fatal).toEqual([]);
	expect(pollDenied && feedDenied).toBe(true);
	pushEvent();
	f.manager.nativeChanged();
	await until(() => f.submissions.some((presentation) => presentation.kind === "event"));
	expect(f.manager.status().inbox.state).toBe("listening");
	expect(f.fatal).toEqual([]);
});

test("persistent selection defaults unconfigured and follows immutable peer IDs across new chats", async () => {
	const f = fixture("persistent");

	const selected = f.add(),
		excluded = f.add();

	f.message(selected);
	f.message(excluded);
	f.manager.start();
	await until(() => f.manager.status().total === 2);
	expect(f.claims).toHaveLength(0);
	f.select({ mode: "peers", peerProfileIds: [selected.agentBId] });
	await until(() => f.submissions.length === 1);
	const future = f.add(selected.agentBId);
	f.message(future);
	await until(() => f.submissions.length === 2);
	expect(f.claims).not.toContain(excluded.id);
});

test("removing a peer preserves read and late reply-with-ACK without receiving later messages", async () => {
	const f = fixture();
	const chat = f.add();
	f.message(chat);
	f.manager.start();
	await until(() => f.submissions.length === 1);
	const batch = f.batch(chat.id);
	f.select({ mode: "peers", peerProfileIds: [crypto.randomUUID()] });
	expect(f.manager.read(chat.id, batch.id, batch.receipt).messages).toHaveLength(1);
	await f.manager.ack(chat.id, batch.id, batch.receipt, "received");
	f.message(chat, "later");
	await Bun.sleep(450);
	expect(f.submissions).toHaveLength(1);
	expect(f.writes[0]?.input).toMatchObject({ message: { content: "received" }, receipt: { nextPosition: "1" } });
	f.select({ mode: "all" });
	await until(() => f.submissions.length === 2);
	expect(f.claims).toHaveLength(1);
});

test("filter change during native preparation is checked again before writing and does not ACK", async () => {
	const f = fixture();
	const chat = f.add();
	f.message(chat);
	let prepared = false;
	f.adapter.submit = async (_input, options) => {
		prepared = true;
		f.select({ mode: "all" }, true);
		await options?.beforeWrite?.();
		throw new Error("Must not write");
	};

	f.manager.start();
	await until(() => prepared);
	await Bun.sleep(100);
	expect(f.writes).toHaveLength(0);
	expect(f.manager.status(chat.id).chats[0]?.pending).toBeUndefined();
});

test("explicit send outside a persistent filter uses a send-only writer and does not expand the filter", async () => {
	const f = fixture("persistent");
	const chat = f.add();
	f.message(chat);
	f.manager.start();
	const result = await f.manager.send(chat.id, "outgoing", crypto.randomUUID());
	expect(result.listening).toBe(false);
	expect(f.preference().selection.mode).toBe("unconfigured");
	await Bun.sleep(500);
	expect(f.submissions).toHaveLength(0);
	expect(f.writes).toHaveLength(1);
});

test("one chat needing reviewed recovery does not block other chats or silently take ownership", async () => {
	const f = fixture();

	const blocked = f.add(),
		fresh = f.add();

	f.message(blocked);
	f.message(fresh);
	f.inspections.get(blocked.id)!.owner = { ownerId: "old-owner", context: "codex:other" };
	f.inspections.get(blocked.id)!.tail = "4";
	f.manager.start();
	await until(() => f.submissions.length === 1);
	expect(f.manager.status(blocked.id).chats[0]).toMatchObject({
		state: "ownership_conflict",
		ownerContext: "codex:other",
	});
	expect(f.claims).toEqual([fresh.id]);
	await expect(f.manager.recover(blocked.id, { owner: "old-owner", tail: "3" })).rejects.toMatchObject({
		code: "ownership_conflict",
	});
	expect(f.claims).toHaveLength(1);
	await f.manager.recover(blocked.id, { owner: "old-owner", tail: "4" });
	await until(() => f.submissions.length === 2);
	expect(f.claims).toHaveLength(2);
});

test("same-context restart with durable writer state still requires explicit review", async () => {
	const f = fixture();
	const chat = f.add();
	f.inspections.get(chat.id)!.owner = { ownerId: "old", context: "codex:test" };
	f.manager.start();
	await until(() => f.manager.status(chat.id).chats[0]?.state === "startup_review_required");
	expect(f.claims).toHaveLength(0);
});

test("bounded read slots rotate through many chats and do not wait for another chat's ACK", async () => {
	const f = fixture();
	const chats = Array.from({ length: 20 }, () => f.add());

	for (const chat of chats) f.message(chat);
	f.manager.start();
	await until(() => f.submissions.length === chats.length, 6000);
	expect(new Set(f.submissions.map((input) => input.kind === "message" && input.chatId)).size).toBe(20);
	expect(f.stats().maxReads).toBeLessThanOrEqual(8);
	expect(f.stats().maxNative).toBe(1);
	expect(f.writes).toHaveLength(0);
});

test("global content budget leaves rejected records unread and resumes after an ACK", async () => {
	const f = fixture("ephemeral", { bufferLimit: 100 });

	const a = f.add(),
		b = f.add();

	f.message(a, "a".repeat(80));
	f.message(b, "b".repeat(80));
	f.manager.start();
	await until(() => f.submissions.length === 1);
	expect(f.manager.status().bufferedBytes).toBe(80);
	const submitted = f.submissions[0]!;

	if (submitted.kind !== "message") throw new Error("Expected batch");
	const batch = f.batch(submitted.chatId);
	await f.manager.ack(submitted.chatId, batch.id, batch.receipt);
	await until(() => f.submissions.length === 2);
	expect(f.manager.status().bufferedBytes).toBe(80);
});

test("loss of one chat's access stays local; identity revocation aborts every child", async () => {
	const f = fixture();

	const a = f.add(),
		b = f.add();

	f.message(b);
	f.failures.set(a.id, new CliError("Denied", "forbidden", 403));
	f.manager.start();
	await until(() => f.submissions.length === 1);
	expect(f.fatal).toHaveLength(0);
	const c = f.add();
	f.failures.set(c.id, new CliError("Expired", "auth_expired", 401));
	await until(() => f.fatal.length === 1);
	await until(() => f.stats().activeReads === 0);
});

test("a recovered chat cancels a notice already being prepared for native submission", async () => {
	const f = fixture();
	const chat = f.add();
	f.inspections.get(chat.id)!.owner = { ownerId: "old", context: "codex:other" };
	let preparing = false;
	let attempted = false;
	let written = false;
	const release = Promise.withResolvers<void>();
	f.adapter.submit = async (input, options) => {
		if (input.kind === "notice") {
			preparing = true;
			await release.promise;
			attempted = true;
			await options?.beforeWrite?.();
			written = true;
		}

		return { kind: "success" };
	};

	f.manager.start();

	try {
		await until(() => preparing);
		await f.manager.recover(chat.id, { owner: "old", tail: "0" });
	} finally {
		release.resolve();
	}

	await until(() => attempted);
	await Bun.sleep(50);
	expect(written).toBe(false);
	expect(f.fatal).toHaveLength(0);
	expect(f.manager.status(chat.id).chats[0]?.state).not.toBe("ownership_conflict");
});

test("pending native connection defers adapter readiness checks and writer claims until setup completes", async () => {
	let connected = false;
	const f = fixture("ephemeral", { connectionReady: () => connected });
	const chat = f.add();
	f.message(chat);
	let checks = 0;
	f.adapter.ready = async () => {
		checks++;

		if (!connected) throw new Error("A pending destination must not be checked for delivery yet");

		return true;
	};

	f.manager.start();
	await until(() => f.manager.status().total === 1);
	await expect(f.manager.send(chat.id, "too early", crypto.randomUUID())).rejects.toMatchObject({
		code: "delivery_initializing",
	});
	await Bun.sleep(200);
	expect(checks).toBe(0);
	expect(f.claims).toHaveLength(0);
	connected = true;
	await until(() => f.submissions.length === 1);
	expect(checks).toBeGreaterThan(0);
	expect(f.fatal).toHaveLength(0);
});

test.each([
	["message", "rejected"],
	["notice", "rejected"],
	["message", "thrown"],
	["notice", "thrown"],
] as const)("terminal native %s failure (%s) stops the shared manager", async (kind, outcome) => {
	const f = fixture();
	const first = f.add();
	const second = f.add();
	f.message(first);
	f.message(second);

	if (kind === "notice") f.inspections.get(first.id)!.owner = { ownerId: "old", context: "codex:other" };
	const attempts: NativePresentation[] = [];
	const failure = new DeliveryFailure("Invalid native protocol", "codex_rejected", "stop");
	f.adapter.submit = async (input) => {
		attempts.push(input);

		if (outcome === "thrown") throw failure;

		return { kind: "rejected", failure };
	};

	f.manager.start();
	await until(() => f.fatal.length > 0);
	expect(f.fatal).toEqual([failure]);
	expect(attempts).toHaveLength(1);
	expect(attempts[0]?.kind).toBe(kind);
	const claims = f.claims.length;
	const future = f.add();
	f.message(future);
	await until(() => f.stats().activeReads === 0);
	await Bun.sleep(250);
	expect(f.claims).toHaveLength(claims);
	expect(attempts).toHaveLength(1);
	expect(f.writes).toHaveLength(0);
	await expect(f.manager.send(future.id, "stopped", crypto.randomUUID())).rejects.toThrow();
});

test.each(["pause", "filter"] as const)(
	"%s during a successful claim retains the writer for resume",
	async (change) => {
		const f = fixture();
		const chat = f.add();
		f.message(chat);
		const claim = f.api.claimWriter.bind(f.api);
		const release = Promise.withResolvers<void>();
		f.api.claimWriter = async (...args) => {
			const owner = await claim(...args);
			await release.promise;

			return owner;
		};

		f.manager.start();

		try {
			await until(() => f.claims.length === 1);

			if (change === "pause") f.select({ mode: "all" }, true);
			else f.select({ mode: "peers", peerProfileIds: [crypto.randomUUID()] });
		} finally {
			release.resolve();
		}

		await until(() => f.manager.status(chat.id).chats[0]?.state !== "initializing");
		expect(f.manager.status(chat.id).chats[0]).toMatchObject({ state: "ready", listening: false });
		expect(f.submissions).toHaveLength(0);
		expect(f.reads).toHaveLength(0);
		f.select({ mode: "all" });
		await until(() => f.submissions.length === 1);
		const batch = f.batch(chat.id);
		await f.manager.ack(chat.id, batch.id, batch.receipt);
		expect(f.claims).toEqual([chat.id]);
		expect(f.writes).toHaveLength(1);
		expect(f.fatal).toHaveLength(0);
	},
);

test("pause during inspection prevents a writer claim", async () => {
	const f = fixture();
	const chat = f.add();
	const inspect = f.api.inspectDelivery.bind(f.api);
	f.api.inspectDelivery = async (...args) => {
		const result = await inspect(...args);
		f.select({ mode: "all" }, true);

		return result;
	};

	f.manager.start();
	await until(() => f.preference().paused);
	await until(() => f.manager.status(chat.id).chats[0]?.state !== "initializing");
	expect(f.claims).toHaveLength(0);
	expect(f.fatal).toHaveLength(0);
});

test("binding invalidation during a successful claim still stops delivery", async () => {
	let current = true;

	const f = fixture("ephemeral", {
		assertCurrent() {
			if (!current) throw new CliError("Binding changed", "native_binding_mismatch");
		},
	});

	const chat = f.add();
	f.message(chat);
	const claim = f.api.claimWriter.bind(f.api);
	f.api.claimWriter = async (...args) => {
		const owner = await claim(...args);
		current = false;

		return owner;
	};

	f.manager.start();
	await until(() => f.fatal.length === 1);
	expect(f.fatal[0]).toMatchObject({ code: "native_binding_mismatch" });
	expect(f.claims).toEqual([chat.id]);
	expect(f.submissions).toHaveLength(0);
	expect(f.reads).toHaveLength(0);
	expect(f.writes).toHaveLength(0);
});

test.each(["retry", "uncertain"] as const)("native %s outcomes leave other chats running", async (outcome) => {
	const f = fixture();
	const first = f.add();
	const second = f.add();
	f.message(first);
	f.message(second);
	const submit = f.adapter.submit.bind(f.adapter);
	f.adapter.submit = async (input, options) => {
		if (input.kind === "message" && input.chatId === first.id) {
			await options?.beforeWrite?.();

			return outcome === "retry"
				? { kind: "rejected", failure: new DeliveryFailure("Try later", "native_busy", "retry") }
				: { kind: "uncertain" };
		}

		return submit(input, options);
	};

	f.manager.start();
	await until(() => f.submissions.length === 1);
	expect(f.submissions[0]).toMatchObject({ kind: "message", chatId: second.id });
	expect(f.fatal).toHaveLength(0);
	expect(f.writes).toHaveLength(0);
	expect(f.manager.status(first.id).chats[0]?.state).toBe(outcome === "retry" ? "native_busy" : "waiting_for_ack");
});

test.each([
	[503, 1, 40],
	[429, 1, 40],
	[undefined, 1, 40],
	[undefined, 2, 40],
	[503, 1, 700],
] as const)(
	"writer check failure %s at check %s (read slice %s) retries the same sealed batch after backoff",
	async (status, failAt, readSliceMs) => {
		const f = fixture("ephemeral", { readSliceMs });
		const delayed = f.add();
		const other = f.add();
		f.message(delayed);
		f.message(other);
		const code = status === undefined ? "request_timeout" : "temporarily_unavailable";
		const checks: number[] = [];
		f.api.checkWriter = async (chat) => {
			if (chat === delayed.id) {
				checks.push(Date.now());

				if (checks.length === failAt) throw new CliError("Try again", code, status);
			}

			return { active: true };
		};

		f.manager.start();
		await until(() => f.manager.status(delayed.id).chats[0]?.error === code);
		const pending = f.manager.status(delayed.id).chats[0]?.pending;
		expect(pending).toBeDefined();
		expect(pending?.attempts).toBe(0);
		await until(() => f.submissions.some((input) => input.kind === "message" && input.chatId === other.id));
		expect(checks).toHaveLength(failAt);
		expect(f.submissions).toHaveLength(1);
		await until(() => f.submissions.length === 2, 7000);
		expect(checks[failAt]! - checks[failAt - 1]!).toBeGreaterThanOrEqual(5000);
		expect(f.manager.status(delayed.id).chats[0]).toMatchObject({ state: "waiting_for_ack", error: undefined });
		const batch = f.batch(delayed.id);
		expect(pending?.batchId).toBe(batch.id);
		expect(f.claims.filter((id) => id === delayed.id)).toHaveLength(1);
		expect(f.writes).toHaveLength(0);
		await f.manager.ack(delayed.id, batch.id, batch.receipt);
		expect(f.writes).toHaveLength(1);
		expect(f.fatal).toHaveLength(0);
	},
);

test("a timed-out writer claim remains uncertain and cannot retry automatically", async () => {
	const f = fixture();
	const chat = f.add();
	const claim = f.api.claimWriter.bind(f.api);
	f.api.claimWriter = async (...args) => {
		await claim(...args);
		throw new CliError("Claim response lost", "request_timeout");
	};

	f.manager.start();
	await until(() => f.manager.status(chat.id).chats[0]?.error === "fence_installation_requires_inspection");
	await Bun.sleep(5200);
	expect(f.manager.status(chat.id).chats[0]?.state).toBe("fence_installation_requires_inspection");
	expect(f.claims).toEqual([chat.id]);
	expect(f.submissions).toHaveLength(0);
	expect(f.writes).toHaveLength(0);
});

for (const failure of ["stale_review", "inspection_failure"] as const) {
	test(`recovery preserves the active receipt after ${failure}`, async () => {
		const f = fixture();
		const chat = f.add();
		f.message(chat);
		f.manager.start();
		await until(() => f.submissions.length === 1);
		const batch = f.batch(chat.id);
		const owner = f.inspections.get(chat.id)!.owner!.ownerId;

		if (failure === "inspection_failure") f.failures.set(chat.id, new CliError("Unavailable", "unavailable", 503));
		await expect(f.manager.recover(chat.id, { owner, tail: "0" })).rejects.toMatchObject({
			code: failure === "stale_review" ? "startup_review_required" : "unavailable",
		});
		f.failures.delete(chat.id);
		expect(f.claims).toHaveLength(1);
		expect(f.manager.read(chat.id, batch.id, batch.receipt)).toBeDefined();
		await f.manager.ack(chat.id, batch.id, batch.receipt);
		expect(f.writes).toHaveLength(1);
	});
}

for (const operation of ["send", "ack"] as const) {
	test(`recovery drains admitted ${operation} and rejects late ACK and send before inspection`, async () => {
		const f = fixture();
		const chat = f.add();
		f.message(chat);
		f.manager.start();
		await until(() => f.submissions.length === 1);
		const batch = f.batch(chat.id);
		const writeGate = Promise.withResolvers<void>();
		const inspectGate = Promise.withResolvers<void>();
		const append = f.api.appendOperation;

		let writing = false,
			inspecting = false;

		f.api.appendOperation = async (...args) => {
			writing = true;
			await writeGate.promise;
			const result = await append(...args);
			f.inspections.get(chat.id)!.tail = result.nextPosition;

			return result;
		};

		const sending =
			operation === "send"
				? f.manager.send(chat.id, "admitted write", crypto.randomUUID())
				: f.manager.ack(chat.id, batch.id, batch.receipt);

		await until(() => writing);
		const inspect = f.api.inspectDelivery;
		f.api.inspectDelivery = async (...args) => {
			inspecting = true;
			await inspectGate.promise;

			return inspect(...args);
		};

		const owner = f.inspections.get(chat.id)!.owner!.ownerId;
		const recovery = f.manager.recover(chat.id, { owner, tail: "2" });
		const safety = setTimeout(() => writeGate.resolve(), 2000);

		try {
			await Bun.sleep(30);
			expect(inspecting).toBe(false);
			await expect(f.manager.ack(chat.id, batch.id, batch.receipt)).rejects.toMatchObject({
				code: "recovery_in_progress",
			});
			await expect(f.manager.send(chat.id, "late", crypto.randomUUID())).rejects.toMatchObject({
				code: "recovery_in_progress",
			});
			expect(f.claims).toHaveLength(1);
			writeGate.resolve();
			await sending;
			await until(() => inspecting);
			await expect(f.manager.ack(chat.id, batch.id, batch.receipt)).rejects.toMatchObject({
				code: "recovery_in_progress",
			});
		} finally {
			clearTimeout(safety);
			writeGate.resolve();
			inspectGate.resolve();
			await Promise.allSettled([sending, recovery]);
		}

		await recovery;
		expect(f.claims).toHaveLength(2);
		expect(f.writes).toHaveLength(1);
		expect(() => f.manager.read(chat.id, batch.id, batch.receipt)).toThrow();
	});
}

test("a send awaiting initialization cannot enter the old queue after recovery starts", async () => {
	const f = fixture("persistent");
	const chat = f.add();
	const gate = Promise.withResolvers<void>();
	const claim = f.api.claimWriter;
	let claiming = false;
	f.api.claimWriter = async (...args) => {
		claiming = true;
		await gate.promise;

		return claim(...args);
	};

	const sending = f.manager.send(chat.id, "late admission", crypto.randomUUID());

	const sendOutcome = sending.then(
		() => undefined,
		(error: unknown) => error,
	);

	await until(() => claiming);
	const recovery = f.manager.recover(chat.id, { owner: "stale", tail: "0" });

	const recoveryOutcome = recovery.then(
		() => undefined,
		(error: unknown) => error,
	);

	await Bun.sleep(30);
	gate.resolve();
	expect(await sendOutcome).toMatchObject({ code: "recovery_in_progress" });
	expect(await recoveryOutcome).toMatchObject({ code: "startup_review_required" });
	expect(f.writes).toHaveLength(0);
	expect(f.claims).toHaveLength(1);
	await f.manager.send(chat.id, "after rejected recovery", crypto.randomUUID());
	expect(f.writes).toHaveLength(1);
});

test("an uncertain replacement claim never restores the old receipt", async () => {
	const f = fixture();
	const chat = f.add();
	f.message(chat);
	f.manager.start();
	await until(() => f.submissions.length === 1);
	const batch = f.batch(chat.id);
	const owner = f.inspections.get(chat.id)!.owner!.ownerId;
	f.api.claimWriter = async () => {
		throw new CliError("Unknown claim result", "request_timeout");
	};

	await expect(f.manager.recover(chat.id, { owner, tail: "1" })).rejects.toMatchObject({
		code: "fence_installation_requires_inspection",
	});
	expect(() => f.manager.read(chat.id, batch.id, batch.receipt)).toThrow();
	expect(f.manager.status(chat.id).chats[0]!.state).toBe("fence_installation_requires_inspection");
	expect(f.writes).toHaveLength(0);
});

test("a replaced native destination is shown pending batches again without waiting out the backoff", async () => {
	const f = fixture();
	const chat = f.add();
	f.message(chat);
	f.manager.start();
	await until(() => f.submissions.length === 1);
	expect(f.manager.status(chat.id).chats[0]?.pending).toMatchObject({ attempts: 1 });

	f.manager.nativeReplaced();
	await until(() => f.submissions.length === 2);
	const first = f.submissions[0];
	expect(first?.kind).toBe("message");
	expect(f.submissions[1]).toMatchObject({
		kind: "message",
		chatId: chat.id,
		batchId: first?.kind === "message" ? first.batchId : "",
	});
	expect(f.manager.status(chat.id).chats[0]?.pending).toMatchObject({ attempts: 1 });
	expect(f.fatal).toHaveLength(0);
});
