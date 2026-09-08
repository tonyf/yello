import { DeliveryActions } from "./actions";
import { ClaudeAdapter } from "./claude";
import { DeliveryClient } from "./client";
import { ENGINE_OPERATION_BUDGET_MS, TICK_IDLE_MS } from "./constants";
import { DeliveryDatabase } from "./database";
import { ReceiverEngine, wait } from "./engine";
import { DeliveryFailure } from "./errors";
import { Journal } from "./journal";
import { processIdentity, processOutcome } from "./process-identity";
import type { BindingRow } from "./types";

export class ChannelBinding {
	private readonly pid = process.ppid;
	private readonly start: string | null;
	constructor(private readonly journal: Journal) {
		try {
			this.start = processIdentity(this.pid);
		} catch {
			this.start = null;
		}
	}
	capture(deadline: number, expected?: BindingRow) {
		// Never adopt another process, including an unverifiable parent or a reused PID.
		if (!this.start || process.ppid !== this.pid || processOutcome(this.pid, this.start) !== "alive")
			throw new DeliveryFailure("Claude channel parent is unavailable.", "channel_unbound", "stop");
		const binding = this.journal.binding(this.pid, this.start, deadline);
		if (!binding?.context_key)
			throw new DeliveryFailure("Claude channel has no registered binding.", "channel_unbound", "stop");
		if (
			expected &&
			(expected.context_key !== binding.context_key || expected.binding_revision !== binding.binding_revision)
		)
			throw new DeliveryFailure("Claude channel binding changed.", "binding_changed", "stop");
		return binding;
	}
}

export async function serveChannel() {
	const database = DeliveryDatabase.open({ mode: "write" });
	const journal = new Journal(database);
	const binding = new ChannelBinding(journal);
	const abort = new AbortController();
	const stopped = Promise.withResolvers<void>();
	const stop = () => {
		abort.abort();
		process.stdout.destroy();
		stopped.resolve();
	};
	const writes = new Set<Promise<void>>();
	const pending = new Set<Promise<unknown>>();
	const adapter = new ClaudeAdapter({
		async read(input) {
			const deadline = performance.now() + ENGINE_OPERATION_BUDGET_MS;
			const captured = binding.capture(deadline);
			const receiver = journal.receiver(input.receiverId, deadline);
			const operation = new DeliveryActions(journal, {
				deadline,
				signal: abort.signal,
				verify: () => {
					binding.capture(deadline, captured);
				},
				fences: {
					binding: { pid: captured.pid, processStart: captured.process_start },
					bindingRevision: captured.binding_revision,
					assignmentRevision: input.revision,
					endpointEpoch: receiver.endpoint_epoch,
					routeRevision: receiver.route_revision,
				},
			}).read({ ...input, contextKey: captured.context_key });
			pending.add(operation);
			try {
				return await operation;
			} finally {
				pending.delete(operation);
			}
		},
		async acknowledge(input) {
			const deadline = performance.now() + ENGINE_OPERATION_BUDGET_MS;
			const captured = binding.capture(deadline);
			const receiver = journal.receiver(input.receiverId, deadline);
			return new DeliveryActions(journal, {
				deadline,
				signal: abort.signal,
				verify: () => {
					binding.capture(deadline, captured);
				},
				fences: {
					binding: { pid: captured.pid, processStart: captured.process_start },
					bindingRevision: captured.binding_revision,
					assignmentRevision: input.revision,
					endpointEpoch: receiver.endpoint_epoch,
					routeRevision: receiver.route_revision,
				},
			}).ack({ ...input, contextKey: captured.context_key });
		},
		closed: stop,
	});
	process.stdin.once("end", stop);
	process.stdin.once("close", stop);
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	try {
		const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
		const transport = new StdioServerTransport();
		const send = transport.send.bind(transport);
		transport.send = (message) => {
			const writing = send(message);
			if ("method" in message && message.method === "notifications/claude/channel") {
				writes.add(writing);
				void writing.then(
					() => writes.delete(writing),
					() => writes.delete(writing),
				);
			}
			return writing;
		};
		await adapter.attach(transport);
		await superviseChannel(journal, binding, adapter, abort.signal, writes, stopped.promise);
	} finally {
		stop();
		await Promise.allSettled([...pending]);
		await adapter.close();
		database.close();
		process.stdin.removeListener("end", stop);
		process.stdin.removeListener("close", stop);
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
	}
}

/** Eligibility remains independent of MCP requests and follows registry changes on this captured parent. */
export async function superviseChannel(
	journal: Journal,
	binding: ChannelBinding,
	adapter: ClaudeAdapter,
	signal: AbortSignal,
	writes: Set<Promise<void>>,
	stopped: Promise<void>,
) {
	while (!signal.aborted) {
		let lock: ReturnType<Journal["acquireWorker"]> | undefined;
		let client: DeliveryClient | undefined;
		try {
			const deadline = performance.now() + ENGINE_OPERATION_BUDGET_MS;
			const captured = binding.capture(deadline);
			const assignment = journal.assignment(captured.context_key, deadline);
			switch (true) {
				case assignment?.state !== "active":
				case assignment?.preference !== "auto":
				case !assignment?.receiver_id:
					continue;
			}
			const receiver = journal.receiver(assignment.receiver_id, deadline);
			const eligible =
				Boolean(receiver.enabled) &&
				receiver.endpoint.harness === "claude" &&
				`claude:${receiver.endpoint.sessionId}` === captured.context_key;
			if (!eligible) continue;

			const bound = {
				binding: { pid: captured.pid, processStart: captured.process_start },
				bindingRevision: captured.binding_revision,
			};
			binding.capture(deadline, captured);
			lock = journal.acquireEndpoint(receiver.id, assignment.revision, "channel", Date.now(), deadline, bound);
			client = new DeliveryClient(lock.receiver);
			await new ReceiverEngine({
				journal,
				receiverId: receiver.id,
				client,
				signal: signal,
				fences: {
					...bound,
					owner: lock.owner,
					assignmentRevision: lock.assignment.revision,
					endpointEpoch: lock.receiver.endpoint_epoch,
					routeRevision: lock.receiver.route_revision,
				},
				verify: () => {
					binding.capture(performance.now() + ENGINE_OPERATION_BUDGET_MS, captured);
				},
				connect: async () => ((await adapter.ready()) ? adapter : null),
				closeAdapter: false,
			}).run();
		} catch (error) {
			switch (error instanceof DeliveryFailure && error.code) {
				case "channel_unbound":
				case "binding_changed":
				case "receiver_locked":
				case "owner_stale":
				case "assignment_changed":
				case "assignment_transitioning":
					break;
				default:
					throw error;
			}
		} finally {
			client?.close();
			if (lock) {
				// Binding changes drain normally. Shutdown terminates the output stream.
				await Promise.race([Promise.allSettled([...writes]), stopped]);
				journal.releaseEndpoint(
					lock.receiver.endpoint_key,
					lock.owner,
					performance.now() + ENGINE_OPERATION_BUDGET_MS,
				);
			}
			await wait(TICK_IDLE_MS, signal);
		}
	}
}
