import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { InboxEntry } from "@yellobook/server/events";
import { CliError } from "@/lib/json-output";
import { DeliveryFailure } from "./errors";
import { type InboxApi, InboxLane } from "./inbox-lane";
import { systemClock } from "./lifecycle-types";
import type { NativeAdapter, NativePresentation } from "./offer";

const agentId = "20000000-0000-4000-8000-000000000001";

const generation = "30000000-0000-4000-8000-000000000001";

const lifetimes: AbortController[] = [];

const tasks: Promise<void>[] = [];

afterEach(async () => {
	while (lifetimes.length) lifetimes.pop()?.abort();
	await Promise.allSettled(tasks.splice(0));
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

/** Mirrors the server: leased CAS ownership, fenced monotonic acks, and a stream that stays open until aborted. */
function fakeServer(records: InboxEntry[], owner: { ownerId: string; context: string } | null = null) {
	const state = {
		owner,
		leaseLapsed: false,
		fencingToken: randomUUID(),
		ackPosition: 0,
		claims: [] as Array<{ ownerId: string; context: string; expectedOwnerId: string | null }>,
		checks: 0,
		acks: [] as string[],
		released: 0,
	};

	const fenced = (token: string) => {
		if (token !== state.fencingToken) throw new CliError("Fenced.", "inbox_fenced", 403);
	};

	const api: InboxApi = {
		inspectInbox: async () => ({
			generation,
			tail: String(records.length),
			ackPosition: String(state.ackPosition),
			owner: state.owner && { ...state.owner, generation, leaseExpiresAt: null },
		}),
		claimInbox: async (input) => {
			state.claims.push(input);
			const current = state.owner?.ownerId;

			const granted =
				input.expectedOwnerId === null
					? !current || current === input.ownerId || state.leaseLapsed
					: current === input.expectedOwnerId;

			if (!granted) throw new CliError("Ownership changed.", "ownership_changed", 409);
			state.owner = { ownerId: input.ownerId, context: input.context };
			state.fencingToken = randomUUID();
			state.leaseLapsed = false;

			return {
				ownerId: input.ownerId,
				context: input.context,
				fencingToken: state.fencingToken,
				generation,
				ackPosition: String(state.ackPosition),
			};
		},
		checkInbox: async (input) => {
			state.checks++;
			fenced(input.fencingToken);

			return { active: true };
		},
		releaseInbox: async (input) => {
			fenced(input.fencingToken);
			state.owner = null;
			state.released++;

			return { released: true };
		},
		ackInbox: async (input) => {
			fenced(input.fencingToken);
			state.acks.push(input.nextPosition);
			state.ackPosition = Math.max(state.ackPosition, Number(input.nextPosition));

			return { ackPosition: String(state.ackPosition) };
		},
		inboxStream: async function* (query, signal) {
			yield* records.slice(Number(query.position));
			await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
		},
	};

	/** Another session takes the inbox over, fencing this one out. */
	const takeOver = () => {
		state.owner = { ownerId: randomUUID(), context: "codex:elsewhere" };
		state.fencingToken = randomUUID();
	};

	return { api, state, takeOver };
}

type AdapterBehavior = { ready?: () => boolean; reject?: () => boolean; terminal?: boolean };

function lane(
	api: InboxApi,
	options: { presentable?: () => boolean; fatal?: (error: Error) => void } & AdapterBehavior = {},
) {
	const presented: Extract<NativePresentation, { kind: "event" }>[] = [];
	const calls = { ready: 0, submit: 0 };

	const adapter: NativeAdapter = {
		via: "claude",
		ready: async () => {
			calls.ready++;

			return options.ready?.() ?? true;
		},
		submit: async (presentation, call) => {
			calls.submit++;

			if (options.reject?.())
				return {
					kind: "rejected",
					failure: new DeliveryFailure("Unavailable.", "codex_unavailable", options.terminal ? "stop" : "retry"),
				};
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
		fatal: options.fatal,
		readSliceMs: 50,
		sweepMs: 60_000,
	});

	const lifetime = new AbortController();
	lifetimes.push(lifetime);
	const task = inbox.run(lifetime.signal);
	tasks.push(task);

	return { inbox, presented, calls, task, lifetime };
}

async function until(condition: () => boolean) {
	const deadline = Date.now() + 3000;

	while (!condition()) {
		if (Date.now() > deadline) throw new Error("condition not met");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

test.each(["http_403", "event_authority_unavailable"])(
	"missing event authority (%s) keeps the inbox inactive and a later grant activates it",
	async (code) => {
		const server = fakeServer([entry(0)]);
		const inspect = server.api.inspectInbox;
		const fatal: Error[] = [];
		let allowed = false;

		server.api.inspectInbox = async () => {
			if (!allowed) throw new CliError("Missing event capability", code, 403);

			return inspect();
		};

		const { inbox, presented } = lane(server.api, { fatal: (error) => fatal.push(error) });

		await until(() => inbox.status().lastError === code);
		expect(inbox.status().state).toBe("unsubscribed");
		expect(fatal).toEqual([]);
		allowed = true;
		inbox.activity();
		await until(() => presented.length === 1);
		expect(inbox.listening).toBe(true);
		expect(fatal).toEqual([]);
	},
);

test.each(["http_403", "event_authority_unavailable"])(
	"event authority revoked before presentation (%s) releases only the inbox lane",
	async (code) => {
		const server = fakeServer([entry(0)]);
		const check = server.api.checkInbox;
		const fatal: Error[] = [];
		let allowed = false;

		server.api.checkInbox = async (input) => {
			if (!allowed) throw new CliError("Event authority removed", code, 403);

			return check(input);
		};

		const { inbox, presented } = lane(server.api, { fatal: (error) => fatal.push(error) });

		await until(() => inbox.status().lastError === code);
		expect(inbox.status().state).toBe("unsubscribed");
		expect(inbox.listening).toBe(false);
		expect(presented).toEqual([]);
		expect(server.state.released).toBe(1);
		expect(fatal).toEqual([]);
		allowed = true;
		inbox.activity();
		await until(() => presented.length === 1);
		expect(inbox.listening).toBe(true);
	},
);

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

test("leaves an inbox another session holds until its lease lapses or this session claims it", async () => {
	const other = randomUUID();
	const { api, state } = fakeServer([entry(0)], { ownerId: other, context: "codex:elsewhere" });
	const { inbox, presented } = lane(api);

	await until(() => inbox.status().state === "owned_elsewhere");
	expect(state.claims).toEqual([{ ownerId: expect.any(String), context: "claude:session", expectedOwnerId: null }]);

	expect(await inbox.claim()).toMatchObject({ state: "listening" });
	expect(state.claims.at(-1)).toEqual({
		ownerId: expect.any(String),
		context: "claude:session",
		expectedOwnerId: other,
	});
	await until(() => presented.length === 1);
});

test("claims an inbox whose owner's lease lapsed", async () => {
	const { api, state } = fakeServer([entry(0)], { ownerId: randomUUID(), context: "codex:gone" });
	state.leaseLapsed = true;
	const { presented } = lane(api);

	await until(() => presented.length === 1);
});

test("detaches when another session takes the inbox over, instead of presenting or acking for it", async () => {
	const { api, state, takeOver } = fakeServer([entry(0)]);
	const { inbox, presented, calls } = lane(api);

	await until(() => presented.length === 1);
	takeOver();

	await expect(inbox.ack(presented[0]?.batchId ?? "", presented[0]?.receipt ?? "")).rejects.toMatchObject({
		code: "inbox_fenced",
	});
	expect(inbox.status()).toMatchObject({ state: "owned_elsewhere", pending: null, lastError: "inbox_fenced" });

	const checks = state.checks;
	inbox.renewPresentation();
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(calls.submit).toBe(1);
	expect(state.checks).toBe(checks);
});

test("backs off instead of spinning while native input is not ready", async () => {
	let ready = false;
	const { api } = fakeServer([entry(0)]);
	const { inbox, presented, calls } = lane(api, { ready: () => ready });

	await new Promise((resolve) => setTimeout(resolve, 300));
	expect(calls.ready).toBeLessThanOrEqual(2);
	expect(inbox.status()).toMatchObject({ lastError: "native_not_ready", pending: { attempts: 0 } });

	ready = true;
	inbox.renewPresentation();
	await until(() => presented.length === 1);
});

test("backs off after a rejected presentation and keeps the attempt count", async () => {
	const { api } = fakeServer([entry(0)]);
	const { inbox, calls } = lane(api, { reject: () => true });

	await new Promise((resolve) => setTimeout(resolve, 300));
	expect(calls.submit).toBeLessThanOrEqual(2);
	expect(inbox.status()).toMatchObject({ lastError: "codex_unavailable", pending: { attempts: 0 } });
});

test("hands the inbox back when the session closes", async () => {
	const { api, state } = fakeServer([]);
	const { inbox } = lane(api);

	await until(() => inbox.status().state === "listening");
	await inbox.release();

	expect(state.released).toBe(1);
	expect(state.owner).toBeNull();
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

test("completed ACK receipts survive response loss and later batches", async () => {
	const records = [entry(0)];
	const { api, state } = fakeServer(records);
	const { inbox, presented } = lane(api);
	await until(() => presented.length === 1);
	const first = presented[0]!;
	await inbox.ack(first.batchId, first.receipt);
	records.push(entry(1));
	inbox.activity();
	await until(() => presented.length === 2);
	await inbox.ack(presented[1]!.batchId, presented[1]!.receipt);
	expect(await inbox.ack(first.batchId, first.receipt)).toEqual({ acknowledged: true });
	expect(state.acks).toEqual(["1", "2"]);
	await expect(inbox.ack(first.batchId, "wrong")).rejects.toMatchObject({ code: "invalid_receipt_handle" });
});

test("a lost server ACK response retries the same cursor before caching completion", async () => {
	const { api, state } = fakeServer([entry(0)]);
	let lost = false;

	const { inbox, presented } = lane({
		...api,
		ackInbox: async (input) => {
			const result = await api.ackInbox(input);

			if (!lost) {
				lost = true;
				throw new TypeError("ACK response lost");
			}

			return result;
		},
	});

	await until(() => presented.length === 1);
	const batch = presented[0]!;
	await expect(inbox.ack(batch.batchId, batch.receipt)).rejects.toThrow("ACK response lost");
	expect(await inbox.ack(batch.batchId, batch.receipt)).toEqual({ acknowledged: true });
	expect(await inbox.ack(batch.batchId, batch.receipt)).toEqual({ acknowledged: true });
	expect(state.acks).toEqual(["1", "1"]);
});

test("uses the claim cursor when another session ACKs after inspection", async () => {
	const { api, state } = fakeServer([entry(0), entry(1), entry(2)]);

	const { presented } = lane({
		...api,
		claimInbox: async (input) => {
			state.ackPosition = 2;

			return api.claimInbox(input);
		},
	});

	await until(() => presented.length === 1);
	expect(presented[0]!.events.map((event) => event.payload)).toEqual(['{"position":2}']);
});

test("an explicit claim reports an ownership race instead of success", async () => {
	const { api } = fakeServer([], { ownerId: randomUUID(), context: "elsewhere" });

	const { inbox } = lane({
		...api,
		claimInbox: async () => {
			throw new CliError("Changed", "ownership_changed", 409);
		},
	});

	await until(() => inbox.status().state === "owned_elsewhere");
	await expect(inbox.claim()).rejects.toMatchObject({ code: "ownership_changed" });
});

test("releases a claim that arrives after shutdown", async () => {
	const { api, state } = fakeServer([]);
	const claimed = Promise.withResolvers<Awaited<ReturnType<InboxApi["claimInbox"]>>>();
	let input: Parameters<InboxApi["claimInbox"]>[0] | undefined;

	const { inbox, task } = lane({
		...api,
		claimInbox: async (value) => {
			input = value;

			return claimed.promise;
		},
	});

	await until(() => Boolean(input));
	await inbox.release();
	claimed.resolve(await api.claimInbox(input!));
	await task;
	expect(state.released).toBe(1);
	expect(state.owner).toBeNull();
});

test("rechecks pause after the final remote ownership check before native input", async () => {
	const { api } = fakeServer([entry(0)]);
	let checks = 0;
	let paused = false;

	const { inbox, calls, presented } = lane(
		{
			...api,
			checkInbox: async (input, signal) => {
				const result = await api.checkInbox(input, signal);

				if (++checks === 2) paused = true;

				return result;
			},
		},
		{ presentable: () => !paused },
	);

	await until(() => checks === 2);
	await Bun.sleep(30);
	expect(calls.submit).toBe(1);
	expect(presented).toEqual([]);
	expect(inbox.status().pending?.attempts).toBe(0);
});

test("a terminal native failure stops retries and releases ownership", async () => {
	const { api, state } = fakeServer([entry(0)]);
	const { inbox, calls, task } = lane(api, { reject: () => true, terminal: true });
	await task;
	expect(calls.submit).toBe(1);
	expect(state.released).toBe(1);
	expect(inbox.status()).toMatchObject({ state: "failed", needsAttention: true, lastError: "codex_unavailable" });
});
