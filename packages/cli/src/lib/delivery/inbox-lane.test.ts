import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { InboxEntry } from "@yellobook/server/events";
import { CliError } from "@/lib/json-output";
import { type InboxApi, InboxLane } from "./inbox-lane";
import { systemClock } from "./lifecycle-types";
import type { NativeAdapter, NativePresentation } from "./offer";

const agentId = "20000000-0000-4000-8000-000000000001";

const generation = "30000000-0000-4000-8000-000000000001";

const lifetimes: AbortController[] = [];

afterEach(() => {
	while (lifetimes.length) lifetimes.pop()?.abort();
});

function entry(position: number, deliveryId: string = randomUUID()): InboxEntry {
	return {
		position: String(position),
		timestamp: new Date().toISOString(),
		record: {
			v: 1,
			type: "event.delivery",
			deliveryId,
			agentId,
			subscriptionId: "40000000-0000-4000-8000-000000000001",
			instruction: null,
			event: { id: `event-${position}`, type: "gmail", key: "gmail-inbox", payload: { position } },
			matchedAt: new Date().toISOString(),
		},
	};
}

/** Mirrors the server: CAS ownership, fenced monotonic acks, and a stream that stays open until aborted. */
function fakeServer(records: InboxEntry[], owner: { ownerId: string; context: string } | null = null) {
	const state = {
		owner,
		fencingToken: randomUUID(),
		ackPosition: 0,
		claims: [] as Array<{ ownerId: string; context: string; expectedOwnerId: string | null }>,
		acks: [] as string[],
	};

	const api: InboxApi = {
		inspectInbox: async () => ({
			generation,
			tail: String(records.length),
			ackPosition: String(state.ackPosition),
			owner: state.owner && { ...state.owner, generation },
		}),
		claimInbox: async (input) => {
			state.claims.push(input);

			if (state.owner && state.owner.ownerId !== input.expectedOwnerId)
				throw new CliError("Ownership changed.", "ownership_changed", 409);
			state.owner = { ownerId: input.ownerId, context: input.context };
			state.fencingToken = randomUUID();

			return { ownerId: input.ownerId, context: input.context, fencingToken: state.fencingToken, generation };
		},
		checkInbox: async (input) => {
			if (input.fencingToken !== state.fencingToken) throw new CliError("Fenced.", "inbox_fenced", 403);

			return { active: true };
		},
		ackInbox: async (input) => {
			if (input.fencingToken !== state.fencingToken) throw new CliError("Fenced.", "inbox_fenced", 403);
			state.acks.push(input.nextPosition);
			state.ackPosition = Math.max(state.ackPosition, Number(input.nextPosition));

			return { ackPosition: String(state.ackPosition) };
		},
		inboxStream: async function* (query, signal) {
			yield* records.slice(Number(query.position));
			await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
		},
	};

	return { api, state };
}

function lane(api: InboxApi, options: { presentable?: () => boolean } = {}) {
	const presented: Extract<NativePresentation, { kind: "event" }>[] = [];

	const adapter: NativeAdapter = {
		via: "claude",
		ready: async () => true,
		submit: async (presentation, call) => {
			await call?.beforeWrite?.();

			if (presentation.kind === "event") presented.push(presentation);

			return { kind: "success" };
		},
		close: async () => {},
	};

	const inbox = new InboxLane({
		api,
		adapter,
		commandPrefix: "yello delivery",
		contextKey: "claude:session",
		clock: systemClock,
		present: async (run) => {
			await run();

			return { kind: "completed" };
		},
		presentable: options.presentable ?? (() => true),
		assertCurrent: () => {},
		readSliceMs: 50,
		sweepMs: 60_000,
	});

	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	void inbox.run(lifetime.signal);

	return { inbox, presented };
}

async function until(condition: () => boolean) {
	const deadline = Date.now() + 3000;

	while (!condition()) {
		if (Date.now() > deadline) throw new Error("condition not met");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

test("claims an unowned inbox, presents new events as one batch, and acknowledges past them", async () => {
	const { api, state } = fakeServer([entry(0), entry(1)]);
	const { inbox, presented } = lane(api);

	await until(() => presented.length === 1);
	const [batch] = presented;

	expect(state.claims).toEqual([{ ownerId: expect.any(String), context: "claude:session", expectedOwnerId: null }]);
	expect(batch?.events.map((event) => event.payload)).toEqual(['{"position":0}', '{"position":1}']);
	expect(batch?.ack).toBe(`yello delivery ack --inbox --batch ${batch?.batchId} --receipt ${batch?.receipt}`);
	expect(batch?.content).toContain('"inbox":true');

	expect(inbox.read(batch?.batchId ?? "", batch?.receipt ?? "").entries).toHaveLength(2);
	expect(await inbox.ack(batch?.batchId ?? "", batch?.receipt ?? "")).toEqual({ acknowledged: true });
	expect(state.acks).toEqual(["2"]);
	expect(inbox.status()).toMatchObject({ state: "listening", position: "2", pending: null });
});

test("never presents a repeated delivery id, and acknowledges past batches that only repeat", async () => {
	const repeated = randomUUID();
	const records = [entry(0, repeated), entry(1, repeated)];
	const { api, state } = fakeServer(records);
	const { inbox, presented } = lane(api);

	await until(() => presented.length === 1);
	expect(presented[0]?.events).toHaveLength(1);
	await inbox.ack(presented[0]?.batchId ?? "", presented[0]?.receipt ?? "");

	records.push(entry(2, repeated));
	inbox.activity();

	await until(() => state.acks.length === 2);
	expect(state.acks).toEqual(["2", "3"]);
	expect(presented).toHaveLength(1);
});

test("leaves an inbox another session owns until this session claims it", async () => {
	const other = randomUUID();
	const { api, state } = fakeServer([entry(0)], { ownerId: other, context: "codex:elsewhere" });
	const { inbox, presented } = lane(api);

	await until(() => inbox.status().state === "owned_elsewhere");
	expect(state.claims).toEqual([]);

	expect(await inbox.claim()).toMatchObject({ state: "listening" });
	expect(state.claims).toEqual([{ ownerId: expect.any(String), context: "claude:session", expectedOwnerId: other }]);
	await until(() => presented.length === 1);
});

test("reads nothing while delivery is paused", async () => {
	let paused = true;
	const { api } = fakeServer([entry(0)]);
	const { inbox, presented } = lane(api, { presentable: () => !paused });

	await until(() => inbox.status().state === "listening");
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(presented).toEqual([]);

	paused = false;
	inbox.activity();
	await until(() => presented.length === 1);
});

test("rejects a receipt that is not for the presented batch", async () => {
	const { api } = fakeServer([entry(0)]);
	const { inbox, presented } = lane(api);

	await until(() => presented.length === 1);
	expect(() => inbox.read(presented[0]?.batchId ?? "", "stale")).toThrow(
		expect.objectContaining({ code: "invalid_receipt_handle" }),
	);
	await expect(inbox.ack("other", presented[0]?.receipt ?? "")).rejects.toMatchObject({
		code: "invalid_receipt_handle",
	});
});

test("reports an agent without subscriptions as unsubscribed", async () => {
	const { api } = fakeServer([]);

	const { inbox } = lane({
		...api,
		inspectInbox: async () => {
			throw new CliError("No inbox.", "inbox_not_found", 404);
		},
	});

	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(inbox.status()).toMatchObject({ state: "unsubscribed", lastError: null });
});
