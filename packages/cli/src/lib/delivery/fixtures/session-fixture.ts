import { createHash } from "node:crypto";
import type { DiscoveryChat } from "@yellobook/server/chat-discovery";
import {
	newDirectionalLayout,
	type AppendOperation,
	type PositionedRecord,
} from "@yellobook/server/directional-protocol";
import { CliError } from "@/lib/json-output";
import type { DiscoveryOptions } from "../discovery";
import { clockDelay } from "../lifecycle-types";
import type { NativeAdapter, NativePresentation } from "../offer";
import { SessionDeliveryManager, type SessionDeliveryOptions } from "../session-manager";
import { initialPreference, type DeliverySelection } from "../subscription";
import { TestClock } from "./test-clock";

/** Controlled API/native effects and a monotonic clock. No server, wall-clock sleep, or model turns. */
// The fixture deliberately keeps its controlled effects in one private closure.
// oxlint-disable-next-line complexity/complexity
export function sessionFixture(overrides: Partial<SessionDeliveryOptions> = {}) {
	const clock = new TestClock(),
		profileId = crypto.randomUUID(),
		contextKey = "codex:lifecycle-test";

	let preference = initialPreference({ contextKey, serverUrl: "https://test.example", profileId }, "ephemeral");

	const chats: DiscoveryChat[] = [],
		records = new Map<string, PositionedRecord[]>();

	type ApiInspection = Awaited<ReturnType<SessionDeliveryOptions["api"]["inspectDelivery"]>>;

	type Inspection = Omit<ApiInspection, "owner"> & { owner: ApiInspection["owner"] | null };

	const inspections = new Map<string, Inspection>(),
		failures = new Map<string, Error>();

	const reads: { chat: string; position: string; time: number }[] = [];

	const claims: string[] = [],
		checks: string[] = [],
		inspectionsRead: string[] = [];

	const writes: { chat: string; input: AppendOperation }[] = [],
		submissions: NativePresentation[] = [],
		fatal: unknown[] = [];

	let activeReads = 0,
		readiness = 0;

	const adapter: NativeAdapter = {
		via: "codex",
		close: async () => {},
		ready: async () => {
			readiness++;

			return true;
		},
		submit: async (input, options) => {
			await options?.beforeWrite?.();
			submissions.push(input);

			return { kind: "success" };
		},
	};

	const api = {
		// Keep the fake-clock fixture independent of real asynchronous crypto work.
		detectPii: async (content: string) => ({
			v: 1,
			sha256: createHash("sha256").update(content).digest("hex"),
			spans: [],
		}),
		inspectDelivery: async (chat: string) => {
			inspectionsRead.push(chat);

			if (failures.has(chat)) throw failures.get(chat);
			const value = inspections.get(chat);

			if (!value) throw new CliError("Missing", "chat_not_found", 404);

			return structuredClone(value);
		},
		claimWriter: async (chat: string, input: { ownerId: string; expectedPosition: string; context: string }) => {
			claims.push(chat);
			const inspection = inspections.get(chat)!;

			if (inspection.tail !== input.expectedPosition) throw new CliError("Tail changed", "position_conflict", 409);
			const owner = { ownerId: input.ownerId, context: input.context, fencingToken: crypto.randomUUID() };
			Object.assign(inspection, { owner, tail: String(BigInt(inspection.tail) + 1n) });

			return { owner, nextPosition: inspection.tail };
		},
		checkWriter: async (chat: string) => {
			checks.push(chat);

			return {};
		},
		appendOperation: async (chat: string, input: AppendOperation) => {
			writes.push({ chat, input });
			const inspection = inspections.get(chat)!;
			inspection.tail = String(
				BigInt(input.expectedPosition) + BigInt(Number(!!input.message) + Number(!!input.receipt)),
			);

			return { nextPosition: inspection.tail };
		},
		async *stream(chat: string, query: { position: string }, signal: AbortSignal) {
			reads.push({ chat, position: query.position, time: clock.now() });
			activeReads++;

			try {
				if (failures.has(chat)) throw failures.get(chat);

				for (const entry of records.get(chat) ?? []) {
					signal.throwIfAborted();

					if (BigInt(entry.position) >= BigInt(query.position)) yield { entry };
				}

				await clockDelay(clock, 10000, signal);
			} finally {
				activeReads--;
			}
		},
	} as unknown as SessionDeliveryOptions["api"];

	let events: DiscoveryOptions;
	let traversal = 0;

	const manager = new SessionDeliveryManager({
		profileId,
		contextKey,
		api,
		adapter,
		preference: () => preference,
		assertCurrent() {},
		commandPrefix: "yello delivery",
		fatal: (error) => fatal.push(error),
		...overrides,
		clock,
		discovery: (options) => {
			events = options;

			if (overrides.discovery) return overrides.discovery(options);

			return {
				status: () => ({ state: "ready", lastComplete: 0 }),
				run: () =>
					new Promise<void>((resolve) => {
						options.signal.addEventListener("abort", () => resolve(), { once: true });
					}),
				reconcile: () => {},
			};
		},
	});

	function add(content?: string) {
		const id = crypto.randomUUID(),
			peerId = crypto.randomUUID();

		const chat: DiscoveryChat = { id, agentAId: profileId, agentBId: peerId, createdAt: "", participants: [] };
		const [own, peer] = newDirectionalLayout(id, profileId, peerId).directions;
		chats.push(chat);
		inspections.set(id, {
			own,
			peer,
			tail: "0",
			peerTail: "0",
			receipt: null,
			owner: null,
			recent: [],
			latestMessagePosition: "0",
		});
		records.set(id, []);

		if (content !== undefined) message(chat, content);

		return chat;
	}

	function message(chat: DiscoveryChat, content: string) {
		const inspection = inspections.get(chat.id)!,
			entries = records.get(chat.id)!;

		entries.push({
			direction: inspection.peer,
			position: String(entries.length),
			timestamp: "2026-09-10T00:00:00Z",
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
					signature: { alg: "ES256", kid: "test", value: "signature", createdAt: "2026-09-10T00:00:00Z" },
				},
			},
		});
		inspection.peerTail = String(entries.length);
	}

	function batch(chat: string) {
		const input = [...submissions].reverse().find((entry) => entry.kind === "message" && entry.chatId === chat);

		if (!input || input.kind !== "message") throw new Error("No presented batch");
		const receipt = /--receipt (\S+)/.exec(input.content)?.[1];

		if (!receipt) throw new Error("No receipt");

		return { id: input.batchId, receipt };
	}

	function beginTraversal() {
		const id = ++traversal;
		events.traversalStarted?.(id);

		return id;
	}

	function snapshot(value = chats, id = beginTraversal()) {
		try {
			events.snapshot([...value], id);
		} finally {
			events.traversalFinished?.(id);
		}
	}

	return {
		clock,
		manager,
		api,
		adapter,
		profileId,
		contextKey,
		chats,
		inspections,
		failures,
		reads,
		claims,
		checks,
		writes,
		submissions,
		fatal,
		inspectionsRead,
		add,
		message,
		batch,
		records,
		snapshot,
		beginTraversal,
		hint: (chat: string) => events.activity(chat),
		start: async () => {
			manager.start();

			if (!overrides.discovery) snapshot();
			await clock.advance(1000);
		},
		select: (selection: DeliverySelection, paused = false) => {
			preference = { ...preference, selection, paused, revision: crypto.randomUUID() };
			manager.refreshPreference();
		},
		stats: () => ({ activeReads, readiness }),
	};
}
