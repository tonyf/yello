import { describe, expect, test } from "bun:test";
import { codexContext } from "@/lib/session-context";
import type { SessionAssignment } from "@/lib/session-types";
import { STREAM_FRESH_MS } from "./constants";
import type { ReceiverState } from "./receiver-store";
import { type DeliveryEvidence, type DeliveryState, deliveryState } from "./status";
import type { ConnectionState, Queued } from "./types";

const NOW = 5_000_000;
const identityId = "10000000-0000-4000-8000-000000000001";
const runtimeId = "20000000-0000-4000-8000-000000000001";

function assignment(overrides: Partial<SessionAssignment> = {}): SessionAssignment {
	return {
		context: codexContext("thread-a"),
		serverUrl: "https://yello.test",
		identityId,
		runtimeId,
		handle: "owner/agent",
		revision: "rev-1",
		preference: "auto",
		state: "active",
		receiverId: "receiver-1",
		createdAt: NOW - 10_000,
		updatedAt: NOW - 10_000,
		...overrides,
	};
}

function state(overrides: Partial<ReceiverState> = {}): ReceiverState {
	return {
		receiver: {
			id: "receiver-1",
			serverUrl: "https://yello.test",
			runtimeId,
			identityId,
			handle: "owner/agent",
			endpoint: { harness: "codex", threadId: "thread-a", socketPath: "/tmp/control.sock" },
			createdAt: NOW - 10_000,
			replay: false,
			assignment: { contextKey: "codex:thread-a", revision: "rev-1" },
		},
		enabled: true,
		initialDone: true,
		routeRevision: 0,
		scanAt: NOW - 1_000,
		status: { state: "listening" },
		...overrides,
	};
}

const verified: ConnectionState = {
	generation: "gen-1",
	connectedAt: NOW - 5_000,
	verifiedAt: NOW - 4_000,
	active: true,
};
const unverified: ConnectionState = { generation: "gen-1", connectedAt: NOW - 5_000, active: true };
const inactive: ConnectionState = { ...verified, active: false, verifiedAt: undefined };

const batch = {
	kind: "messages" as const,
	id: "batch-1",
	receiverId: "receiver-1",
	identityId,
	createdAt: NOW - 2_000,
	assignmentRevision: "rev-1",
	batch: {
		source: { chatId: "30000000-0000-4000-8000-000000000001", generation: "2026-09-07T00:00:00.000Z" },
		start: "0",
		end: "1",
		tail: "1",
		messages: [],
	},
};
const queuedHead: Queued = { ...batch, phase: "queued", offers: 0 };
const offeredHead: Queued = {
	...batch,
	phase: "offered",
	offers: 1,
	offer: { via: "hook", at: NOW - 1_000, event: "UserPromptSubmit" },
	offeredAt: NOW - 1_000,
};

/** Evidence for a fully healthy receiver; each case perturbs one or two facts. */
function ready(overrides: Partial<DeliveryEvidence> = {}): DeliveryEvidence {
	return {
		assignment: assignment(),
		credentials: true,
		hooksInstalled: true,
		state: state(),
		worker: { pid: 4242, running: true },
		connection: verified,
		head: null,
		now: NOW,
		...overrides,
	};
}

const cases: [string, DeliveryEvidence, DeliveryState][] = [
	["verified push path with a fresh stream", ready(), "ready"],
	["ready with a queued (not yet offered) head", ready({ head: queuedHead }), "ready"],
	["ready without hooks installed still counts as ready", ready({ hooksInstalled: false }), "ready"],
	["paused preference", ready({ assignment: assignment({ preference: "paused" }) }), "offline"],
	["manual preference", ready({ assignment: assignment({ preference: "manual" }) }), "offline"],
	[
		"paused preference wins over missing credentials",
		ready({ assignment: assignment({ preference: "paused" }), credentials: false }),
		"offline",
	],
	["missing credentials", ready({ credentials: false }), "needs_attention"],
	["missing credentials and no receiver", ready({ credentials: false, state: null }), "needs_attention"],
	["credentials but no receiver", ready({ state: null }), "needs_setup"],
	[
		"stopped receiver reporting needs_attention",
		ready({ state: state({ status: { state: "needs_attention", code: "receipt_overdue", message: "x" } }) }),
		"needs_attention",
	],
	[
		"needs_attention wins over an offered head",
		ready({ state: state({ status: { state: "needs_attention", code: "missing_credentials" } }), head: offeredHead }),
		"needs_attention",
	],
	["offered head awaiting acknowledgement", ready({ head: offeredHead }), "awaiting_receipt"],
	["offered head with no worker", ready({ head: offeredHead, worker: null }), "awaiting_receipt"],
	[
		"offered head while retrying",
		ready({ head: offeredHead, state: state({ status: { state: "retrying" } }) }),
		"awaiting_receipt",
	],
	["hooks installed and no worker", ready({ worker: null }), "turn_boundary"],
	["hooks installed and a dead worker", ready({ worker: { pid: 4242, running: false } }), "turn_boundary"],
	[
		"hooks installed, no worker, stale connection state",
		ready({ worker: null, connection: inactive }),
		"turn_boundary",
	],
	["no hooks and no worker", ready({ worker: null, hooksInstalled: false }), "needs_setup"],
	[
		"no hooks and a dead worker",
		ready({ worker: { pid: 4242, running: false }, hooksInstalled: false }),
		"needs_setup",
	],
	["worker running without a push connection", ready({ connection: null }), "connecting"],
	["worker running with an inactive push connection", ready({ connection: inactive }), "connecting"],
	[
		"worker retrying after a transport failure",
		ready({ state: state({ status: { state: "retrying", code: "delivery_disconnected", retryAt: NOW + 500 } }) }),
		"connecting",
	],
	["connected but the probe is unanswered", ready({ connection: unverified }), "verifying"],
	["verified but the stream is stale", ready({ state: state({ scanAt: NOW - STREAM_FRESH_MS }) }), "verifying"],
	[
		"verified and the stream is just fresh enough",
		ready({ state: state({ scanAt: NOW - STREAM_FRESH_MS + 1 }) }),
		"ready",
	],
	["verified but initial discovery is incomplete", ready({ state: state({ initialDone: false }) }), "verifying"],
	["verified but the assignment is switching", ready({ assignment: assignment({ state: "switching" }) }), "verifying"],
	[
		"verified but the receiver is disabled",
		ready({ state: state({ enabled: false, status: { state: "switching" } }) }),
		"verifying",
	],
];

describe("deliveryState", () => {
	test.each(cases)("%s", (_name, evidence, expected) => {
		expect(deliveryState(evidence)).toBe(expected);
	});

	test("covers every state in the design table", () => {
		const produced = new Set(cases.map(([, evidence]) => deliveryState(evidence)));
		const documented: DeliveryState[] = [
			"ready",
			"turn_boundary",
			"awaiting_receipt",
			"connecting",
			"verifying",
			"offline",
			"needs_setup",
			"needs_attention",
		];
		for (const state of documented) expect(produced.has(state)).toBe(true);
	});

	test("is a pure function of its evidence", () => {
		const evidence = ready();
		const snapshot = JSON.stringify(evidence);
		deliveryState(evidence);
		expect(JSON.stringify(evidence)).toBe(snapshot);
	});
});
