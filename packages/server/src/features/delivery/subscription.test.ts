import type {
	DeliveryBatch,
	DeliveryCursor,
	DeliveryStreamEvent,
	DeliveryStreamRequest,
} from "@server/protocol/delivery";
import { afterEach, describe, expect, it } from "vitest";
import { DeliveryError } from "./errors";
import { type SubscriptionDependencies, subscriptionEvents, validateSources } from "./subscription";

const cleanup: Array<() => void> = [];
afterEach(() => {
	for (const close of cleanup.splice(0)) close();
});
const generation = "2026-09-07T00:00:00.000Z";
function fixture() {
	const abort = new AbortController();
	cleanup.push(() => abort.abort());
	const records = new Map<string, number>();
	const versions = new Map<string, string>();
	const waiters = new Set<() => void>();
	let authorized = true;
	let active = 0;
	let pulled = 0;
	const changed = () => {
		for (const wake of [...waiters]) wake();
	};
	const wait = () =>
		new Promise<void>((resolve) => {
			const wake = () => {
				waiters.delete(wake);
				abort.signal.removeEventListener("abort", wake);
				resolve();
			};
			waiters.add(wake);
			abort.signal.addEventListener("abort", wake, { once: true });
			if (abort.signal.aborted) wake();
		});
	const deps: SubscriptionDependencies = {
		identityId: "identity",
		runtimeId: "runtime",
		maintenanceMs: 5,
		authorize: async () => {
			if (!authorized) throw new DeliveryError("receiver_unauthorized", "Revoked", 401);
		},
		list: async () => [...records.keys()],
		describe: async (chatId) => ({
			chatId,
			generation: versions.get(chatId) ?? generation,
			position: String(records.get(chatId) ?? 0),
		}),
		validate: async (source) => {
			if (source.generation !== (versions.get(source.chatId) ?? generation))
				throw new DeliveryError("source_changed", "Replaced", 409);
		},
		read: async function* (source) {
			active++;
			let position = Number(source.position);
			try {
				while (!abort.signal.aborted) {
					if (position >= (records.get(source.chatId) ?? 0)) {
						await wait();
						continue;
					}
					pulled++;
					const batch: DeliveryBatch = {
						source,
						start: String(position),
						end: String(++position),
						tail: String(position),
						messages: [],
					};
					yield batch;
				}
			} finally {
				active--;
			}
		},
	};
	return {
		deps,
		abort,
		active: () => active,
		pulled: () => pulled,
		chat: (id: string, count: number) => {
			records.set(id, count);
			changed();
		},
		revoke: () => {
			authorized = false;
		},
		replace: (id: string) => versions.set(id, "2026-09-08T00:00:00.000Z"),
		open: (request: DeliveryStreamRequest) => subscriptionEvents(deps, request, [...records.keys()], abort.signal),
	};
}
async function initialized(events: AsyncGenerator<DeliveryStreamEvent>) {
	const sources: DeliveryCursor[] = [];
	while (true) {
		const { value } = await events.next();
		if (value?.type === "source") sources.push(value.source);
		if (value?.type === "initialized") return sources;
	}
}
async function batch(events: AsyncGenerator<DeliveryStreamEvent>) {
	while (true) {
		const { value } = await events.next();
		if (value?.type === "batch") return value.batch;
	}
}

describe("multiplexed subscriptions", () => {
	it("captures initial tails and streams later records without polling messages", async () => {
		const f = fixture();
		f.chat("a", 5);
		const stream = f.open({ start: "tail", checkpoints: [] });
		expect(await initialized(stream)).toEqual([{ chatId: "a", generation, position: "5" }]);
		f.chat("a", 6);
		expect(await batch(stream)).toMatchObject({ start: "5", end: "6" });
		f.abort.abort();
		await stream.return(undefined);
	});
	it("replays newly discovered chats even when their first message predates discovery", async () => {
		const f = fixture();
		const stream = f.open({ start: "tail", checkpoints: [] });
		await initialized(stream);
		f.chat("new", 1);
		expect(await batch(stream)).toMatchObject({ source: { chatId: "new" }, start: "0", end: "1" });
		f.abort.abort();
		await stream.return(undefined);
	});
	it("retains captured positions after interrupted initialization and conservatively replays unknown chats", async () => {
		const f = fixture();
		f.chat("a", 5);
		f.chat("b", 7);
		const stream = f.open({ start: "resume", checkpoints: [{ chatId: "a", generation, position: "3" }] });
		expect(await initialized(stream)).toEqual([
			{ chatId: "a", generation, position: "3" },
			{ chatId: "b", generation, position: "0" },
		]);
		f.abort.abort();
		await stream.return(undefined);
	});
	it("keeps independent subscriber positions", async () => {
		const a = fixture();
		const b = fixture();
		a.chat("chat", 5);
		b.chat("chat", 5);
		const one = a.open({ start: "resume", checkpoints: [{ chatId: "chat", generation, position: "1" }] });
		const two = b.open({ start: "resume", checkpoints: [{ chatId: "chat", generation, position: "4" }] });
		await initialized(one);
		await initialized(two);
		expect((await batch(one)).start).toBe("1");
		expect((await batch(two)).start).toBe("4");
		a.abort.abort();
		b.abort.abort();
		await one.return(undefined);
		await two.return(undefined);
	});
	it("bounds prefetch per chat and gives another ready chat a turn", async () => {
		const f = fixture();
		f.chat("a", 100);
		f.chat("b", 100);
		const stream = f.open({ start: "replay", checkpoints: [] });
		await initialized(stream);
		expect((await batch(stream)).source.chatId).toBe("a");
		expect(f.pulled()).toBe(2);
		expect((await batch(stream)).source.chatId).toBe("b");
		expect(f.pulled()).toBe(3);
		f.abort.abort();
		await stream.return(undefined);
		await Promise.resolve();
		expect(f.active()).toBe(0);
	});
	it("rechecks authorization while idle and before offering buffered records", async () => {
		const f = fixture();
		f.chat("a", 1);
		const stream = f.open({ start: "replay", checkpoints: [] });
		await initialized(stream);
		f.revoke();
		await expect(batch(stream)).rejects.toMatchObject({ code: "receiver_unauthorized" });
	});
	it("detects replacement of an idle source", async () => {
		const f = fixture();
		f.chat("a", 0);
		const stream = f.open({ start: "tail", checkpoints: [] });
		await initialized(stream);
		f.replace("a");
		await expect(batch(stream)).rejects.toMatchObject({ code: "source_changed" });
	});
	it("rejects capacity overflow and unavailable saved sources explicitly", () => {
		expect(() =>
			validateSources(
				Array.from({ length: 65 }, (_, i) => String(i)),
				[],
			),
		).toThrow("at most 64");
		expect(() => validateSources([], [{ chatId: "missing", generation, position: "0" }])).toThrow("unavailable");
	});
});

it("attributes unauthorized checkpoints to the first missing chat", () => {
	expect(() =>
		validateSources(
			["allowed"],
			[
				{ chatId: "allowed", generation, position: "0" },
				{ chatId: "first", generation, position: "0" },
				{ chatId: "second", generation, position: "0" },
			],
		),
	).toThrow(expect.objectContaining({ code: "source_unauthorized", chatId: "first" }));
});
