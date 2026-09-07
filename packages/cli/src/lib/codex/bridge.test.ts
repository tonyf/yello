import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEventPage } from "@/lib/events";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { deliveryOutput, prepareEventBatch } from "@/lib/service/delivery";
import { type DeliveryBinding, DeliveryStore } from "@/lib/service/store";
import { findBatchTurn, runWakeupBridge } from "./bridge";
import type { CodexClient, CodexTask } from "./client";

const directories: string[] = [];
afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const config: DeliveryBinding = {
	version: 2,
	source: {
		kind: "chat",
		id: "30000000-0000-4000-8000-000000000001",
		generation: "40000000-0000-4000-8000-000000000001",
	},
	name: "launch",
	serverUrl: "https://yello.test",
	agentId: "20000000-0000-4000-8000-000000000001",
	authAgentId: "runtime-1",
	handle: "alice/launch",
	agentName: "Launch assistant",
	threadId: "task-1",
	taskTitle: "Plan the launch",
	cwd: "/work/launch",
	socket: "/test/codex.sock",
	scope: { chatId: "30000000-0000-4000-8000-000000000001" },
	scopeTitle: "Chat with Maya",
	enabled: true,
	approvedAt: new Date().toISOString(),
};
const page: AgentEventPage = {
	version: 2,
	source: config.source,
	fromSeqNum: "0",
	events: [
		{
			seqNum: "0",
			eventId: "event-0",
			kind: "chat.message",
			chatId: config.scope.chatId ?? null,
			messageSeqNum: "0",
			createdAt: new Date().toISOString(),
		},
	],
	nextSeqNum: "1",
	hasMore: false,
};

function harness() {
	const directory = mkdtempSync(join(tmpdir(), "yello-wakeup-test-"));
	directories.push(directory);
	const store = new DeliveryStore(directory);
	store.create(config, "0");
	store.finalizeRoute(config.name, config.source, "0");
	const signal = new AbortController();
	const task: CodexTask = {
		id: config.threadId,
		name: config.taskTitle,
		cwd: config.cwd,
		status: { type: "idle" },
		turns: [],
	};
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	let loseResponse = false;
	let failBeforeAccept = false;
	let denyAccess = false;
	let firstActive = false;
	let failWakeupReport = false;
	let failReportType = "codex.wakeup";
	const client = {
		listeners: new Set(),
		initialize: async () => {},
		close: () => {},
		assertNotArchived: async () => {},
		readTask: async () => {
			if (firstActive) {
				firstActive = false;
				return { ...task, status: { type: "active", activeFlags: ["waitingOnApproval"] } };
			}
			return task;
		},
		request: async (method: string, params: Record<string, unknown>) => {
			calls.push({ method, params });
			if (method === "turn/start") {
				if (failBeforeAccept) throw new CliError("disconnected", "codex_unavailable");
				const toolOutput = params.toolOutput as { name: string; namespace: string; output: string };
				task.turns?.push({
					id: "turn-1",
					status: "completed",
					items: [{ type: "functionCallOutput", id: "item-1", ...toolOutput }],
				});
				if (loseResponse) throw new CliError("response lost", "codex_request_timeout");
				return { turn: { id: "turn-1" } };
			}
			return {};
		},
	};
	const runtime = {
		serverUrl: config.serverUrl,
		authAgentId: config.authAgentId,
		agent: { id: config.agentId },
		api: {
			self: async () => ({ id: config.agentId, agentAuthId: config.authAgentId }),
			events: async () => {
				if (denyAccess) throw new CliError("removed", "http_404", 404);
				return page;
			},
			eventStream: async function* () {
				yield page;
			},
		},
	} as unknown as AgentRuntime;
	const run = () =>
		runWakeupBridge({
			store,
			name: config.name,
			runtime,
			signal: signal.signal,
			connect: () => client as unknown as CodexClient,
			pollMs: 1,
			cooldownMs: 0,
			emit: async (type) => {
				if (type === failReportType && failWakeupReport) {
					if (type === "codex.completed") {
						setTimeout(() => signal.abort(), 0);
						runtime.api.eventStream = async function* () {
							await new Promise((resolve) => setTimeout(resolve, 5));
							yield* [];
						};
					}
					throw new Error("Status output unavailable");
				}
				if (type === "codex.completed") signal.abort();
			},
		});
	return {
		store,
		directory,
		signal,
		task,
		calls,
		run,
		runtime,
		client,
		failWakeupReport: (type = "codex.wakeup") => {
			failReportType = type;
			failWakeupReport = true;
		},
		loseResponse: () => {
			loseResponse = true;
		},
		failBeforeAccept: () => {
			failBeforeAccept = true;
		},
		denyAccess: () => {
			denyAccess = true;
		},
		activeOnce: () => {
			firstActive = true;
		},
	};
}

describe("Codex event bridge", () => {
	test.each([
		"codex.wakeup",
		"codex.connected",
		"codex.completed",
	])("completes delivery when %s status output fails", async (type) => {
		const h = harness();
		h.failWakeupReport(type);
		try {
			await h.run();
			expect(h.calls.map((call) => call.method)).toEqual(["turn/start"]);
			expect(h.store.get(config.name)).toMatchObject({
				config: { enabled: true },
				journal: { nextSeqNum: "1", pending: null },
			});
		} finally {
			h.store.close();
		}
	});
	test("backs off after clean stream EOF and reconnects from the saved cursor", async () => {
		const h = harness();
		const cursors: string[] = [];
		const events: string[] = [];
		let endedAt = 0;
		let reconnectedAt = 0;
		h.runtime.api.eventStream = async function* (_scope, cursor) {
			cursors.push(cursor);
			if (cursors.length === 1) {
				yield { ...page, events: [], nextSeqNum: "7" };
				endedAt = performance.now();
				return;
			}
			reconnectedAt = performance.now();
			h.signal.abort();
		};
		try {
			await runWakeupBridge({
				store: h.store,
				name: config.name,
				runtime: h.runtime,
				signal: h.signal.signal,
				connect: () => h.client as unknown as CodexClient,
				emit: async (type) => {
					events.push(type);
				},
			});
			expect(cursors).toEqual(["0", "7"]);
			expect(events).toEqual(["codex.connected", "codex.reconnecting", "codex.connected"]);
			expect(reconnectedAt - endedAt).toBeGreaterThanOrEqual(490);
			expect(h.calls).toEqual([]);
			expect(h.store.get(config.name)).toMatchObject({
				config: { enabled: true },
				journal: { nextSeqNum: "7", pending: null },
			});
		} finally {
			h.store.close();
		}
	});
	test("delivers tool output once and checkpoints only after completion", async () => {
		const h = harness();
		try {
			await h.run();
			expect(h.calls.map((c) => c.method)).toEqual(["turn/start"]);
			expect(h.calls[0]?.params.input).toEqual([]);
			expect(h.calls[0]?.params).not.toHaveProperty("approvalPolicy");
			expect(h.calls[0]?.params).not.toHaveProperty("sandboxPolicy");
			expect(h.store.get(config.name).journal).toMatchObject({ nextSeqNum: "1", pending: null });
		} finally {
			h.store.close();
		}
	});
	test("waits for an active user turn instead of steering it", async () => {
		const h = harness();
		h.activeOnce();
		try {
			await h.run();
			expect(h.calls.map((c) => c.method)).toEqual(["turn/start"]);
		} finally {
			h.store.close();
		}
	});
	test("recovers an accepted batch after a lost response without another turn", async () => {
		const h = harness();
		h.loseResponse();
		try {
			await expect(h.run()).rejects.toMatchObject({ code: "codex_request_timeout" });
			expect(h.store.get(config.name).journal.pending?.phase).toBe("uncertain");
			expect(h.store.get(config.name).journal.nextSeqNum).toBe("0");
			h.store.setEnabled(config.name, true);
			const readTask = h.client.readTask;
			let reads = 0;
			h.client.readTask = async () => {
				if (reads++ === 0) throw new CliError("history timed out", "codex_request_timeout");
				return readTask();
			};
			await h.run();
			expect(reads).toBeGreaterThan(1);
			expect(h.calls).toHaveLength(1);
			expect(h.store.get(config.name).journal.nextSeqNum).toBe("1");
		} finally {
			h.store.close();
		}
	});
	test("does not retry an uncertain batch absent from history", async () => {
		const h = harness();
		h.failBeforeAccept();
		try {
			await expect(h.run()).rejects.toMatchObject({ code: "codex_unavailable" });
			h.store.setEnabled(config.name, true);
			await expect(h.run()).rejects.toMatchObject({ code: "codex_delivery_uncertain" });
			expect(h.calls).toHaveLength(1);
			expect(h.store.get(config.name).config.enabled).toBe(false);
		} finally {
			h.store.close();
		}
	});
	test("rechecks resource authorization before dispatching cached events", async () => {
		const h = harness();
		h.denyAccess();
		try {
			await expect(h.run()).rejects.toMatchObject({ status: 404 });
			expect(h.calls).toEqual([]);
			expect(h.store.get(config.name).journal.pending?.phase).toBe("prepared");
		} finally {
			h.store.close();
		}
	});
	test("does not dispatch after a local pause", async () => {
		const h = harness();
		h.store.setEnabled(config.name, false);
		try {
			await h.run();
			expect(h.calls).toEqual([]);
		} finally {
			h.store.close();
		}
	});
	test("does not cross an identity or working-directory change", async () => {
		const h = harness();
		h.task.cwd = "/different/project";
		try {
			await expect(h.run()).rejects.toMatchObject({ code: "codex_task_changed" });
			expect(h.calls).toEqual([]);
		} finally {
			h.store.close();
		}
	});
	test("keeps batch markers distinct from peer-controlled messages", () => {
		const h = harness();
		try {
			const journal = h.store.get(config.name).journal;
			const batch = prepareEventBatch(journal, page, config.source);
			if (!batch) throw new Error("Expected batch");
			const output = JSON.parse(deliveryOutput(config, batch));
			expect(output.identity.handle).toBe(config.handle);
			expect(output.events[0].messageSeqNum).toBe("0");
			h.task.turns?.push({
				id: "wrong",
				status: "completed",
				items: [
					{
						type: "userMessage",
						name: "yello_events",
						namespace: "yello",
						output: JSON.stringify({ batchId: batch.batchId }),
					},
				],
			});
			expect(findBatchTurn(h.task, batch.batchId)).toBeUndefined();
		} finally {
			h.store.close();
		}
	});
	test("persists the journal and excludes another bridge for the same task", () => {
		const h = harness();
		const second = new DeliveryStore(h.directory);
		try {
			const release = h.store.lease(config);
			expect(() => second.lease({ ...config, name: "another" })).toThrow("already owns");
			const { journal } = h.store.get(config.name);
			journal.pending = prepareEventBatch(journal, page, config.source);
			h.store.saveJournal(config.name, journal);
			expect(second.get(config.name).journal.pending?.batchId).toBe(journal.pending?.batchId);
			release();
			second.lease(config)();
		} finally {
			second.close();
			h.store.close();
		}
	});
});

test("pauses at the hourly limit without dispatching or advancing the checkpoint", async () => {
	const h = harness();
	try {
		const { journal } = h.store.get(config.name);
		journal.windowStartedAt = Date.now();
		journal.wakeCount = 20;
		h.store.saveJournal(config.name, journal);
		await expect(h.run()).rejects.toMatchObject({ code: "codex_wakeup_limit" });
		expect(h.calls).toHaveLength(0);
		expect(h.store.get(config.name)).toMatchObject({ config: { enabled: false }, journal: { nextSeqNum: "0" } });
	} finally {
		h.store.close();
	}
});

test.each(["failed", "interrupted"])("preserves an accepted %s turn for review", async (status) => {
	const h = harness();
	try {
		const { journal } = h.store.get(config.name);
		const batch = prepareEventBatch(journal, page, config.source);
		if (!batch) throw new Error("Expected batch");
		batch.phase = "accepted";
		batch.turnId = "old-turn";
		journal.pending = batch;
		h.store.saveJournal(config.name, journal);
		h.task.turns = [{ id: "old-turn", status, items: [] }];
		await expect(h.run()).rejects.toMatchObject({ code: "codex_turn_incomplete" });
		expect(h.calls).toHaveLength(0);
		expect(h.store.get(config.name)).toMatchObject({
			config: { enabled: false },
			journal: { nextSeqNum: "0", pending: { phase: "accepted" } },
		});
	} finally {
		h.store.close();
	}
});

test.each([
	{ ...page, fromSeqNum: "1", nextSeqNum: "2", events: [] },
	{ ...page, source: { ...config.source, generation: "50000000-0000-4000-8000-000000000001" } },
])("rejects a discontinuous page or changed generation without checkpointing", (invalid) => {
	const h = harness();
	try {
		const { journal } = h.store.get(config.name);
		expect(() => prepareEventBatch(journal, { ...invalid, events: [...invalid.events] }, config.source)).toThrow(
			"saved checkpoint",
		);
		expect(h.store.get(config.name).journal.nextSeqNum).toBe("0");
	} finally {
		h.store.close();
	}
});

test("preserves exact positions beyond the JavaScript integer range through a pending batch", () => {
	const h = harness();
	try {
		const { journal } = h.store.get(config.name);
		journal.nextSeqNum = "9007199254740993";
		journal.pending = prepareEventBatch(
			journal,
			{
				...page,
				fromSeqNum: journal.nextSeqNum,
				nextSeqNum: "9007199254740994",
				events: page.events.map((event) => ({
					...event,
					seqNum: journal.nextSeqNum,
					messageSeqNum: journal.nextSeqNum,
				})),
			},
			config.source,
		);
		h.store.saveJournal(config.name, journal);
		expect(h.store.get(config.name).journal.pending?.nextSeqNum).toBe("9007199254740994");
	} finally {
		h.store.close();
	}
});

test("waits for the live task to settle before interpreting incomplete history as terminal", async () => {
	const h = harness();
	try {
		const { journal } = h.store.get(config.name);
		const batch = prepareEventBatch(journal, page, config.source);
		if (!batch) throw new Error("Missing batch");
		journal.pending = { ...batch, phase: "accepted", turnId: "settling" };
		h.store.saveJournal(config.name, journal);
		let reads = 0;
		h.client.readTask = async () => ({
			...h.task,
			status: { type: reads++ === 0 ? "active" : "idle" },
			turns: [{ id: "settling", status: reads === 1 ? "interrupted" : "completed", items: [] }],
		});
		await h.run();
		expect(h.store.get(config.name).journal).toMatchObject({ nextSeqNum: "1", pending: null });
		expect(h.calls).toEqual([]);
	} finally {
		h.store.close();
	}
});
