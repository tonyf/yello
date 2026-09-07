import { isTransientError } from "@/lib/api";
import { resolveAgentTarget } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { type AgentRuntime, getServerUrl, withAgentRuntime } from "@/lib/runtime";
import { deliveryOutput, prepareEventBatch, waitForDelivery } from "@/lib/service/delivery";
import { type DeliveryBinding, type DeliveryJournal, DeliveryStore } from "@/lib/service/store";
import { bindRemoteRoute } from "./remote";
import { assertSavedRoute, assertSessionRoute, recordSession } from "./sessions";

export async function runClaudeCollector(
	store: DeliveryStore,
	name: string,
	runtime: AgentRuntime,
	signal: AbortSignal,
	options: { wait?: typeof waitForDelivery; random?: () => number } = {},
) {
	const wait = options.wait ?? waitForDelivery;
	let retryMs = 500;
	const { config } = store.get(name);
	if (
		config.agentId !== runtime.agent.id ||
		config.authAgentId !== runtime.authAgentId ||
		config.serverUrl !== runtime.serverUrl
	)
		throw new CliError("Route identity mismatch.", "identity_mismatch");
	const release = store.lease(config);
	try {
		while (!signal.aborted && store.get(name).config.enabled) {
			const { journal } = store.get(name);
			if (journal.pending) {
				await wait(1000, signal);
				continue;
			}
			const progressed = await collectPage(store, config, journal, runtime, signal);
			if (progressed) retryMs = 500;
			await wait(retryMs + Math.floor(((options.random ?? Math.random)() * retryMs) / 4), signal);
			if (!progressed) retryMs = Math.min(30000, retryMs * 2);
		}
	} finally {
		release();
	}
}

async function collectPage(
	store: DeliveryStore,
	config: DeliveryBinding,
	journal: DeliveryJournal,
	runtime: AgentRuntime,
	signal: AbortSignal,
) {
	let progressed = false;
	try {
		for await (const page of runtime.api.eventStream(
			config.scope,
			journal.nextSeqNum,
			AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
			config.source,
			config.remote,
		)) {
			if (signal.aborted || !store.get(config.name).config.enabled) break;
			progressed = true;
			journal.lastError = undefined;
			journal.pending = prepareEventBatch(journal, page, config.source);
			if (!journal.pending) journal.nextSeqNum = page.nextSeqNum;
			else journal.lastWakeAt = 0;
			store.saveJournal(config.name, journal);
			if (journal.pending) break;
		}
	} catch (error) {
		if (signal.aborted) return progressed;
		recordClaudeFailure(store, config.name, error);
		if (!isCollectionTransient(error)) throw error;
	}
	return progressed;
}

export function claimClaudeBatch(store: DeliveryStore, name: string) {
	return store.transaction(() => {
		const current = store.get(name);
		if (!current.config.enabled || !current.journal.pending || Date.now() - current.journal.lastWakeAt < 30_000)
			return null;
		current.journal.lastWakeAt = Date.now();
		store.saveJournal(name, current.journal);
		return current.journal.pending;
	});
}

export async function claimAuthorizedClaudeBatch(store: DeliveryStore, config: DeliveryBinding, runtime: AgentRuntime) {
	try {
		const remote = bindRemoteRoute(store, config, runtime);
		const { journal } = store.get(config.name);
		await runtime.api.events(config.scope, journal.nextSeqNum, config.source, remote);
		// Re-read after network awaits; acknowledgment or pause may have changed the batch.
		return claimClaudeBatch(store, config.name);
	} catch (error) {
		recordClaudeFailure(store, config.name, error);
		throw error;
	}
}

export async function drainClaude(sessionId: string, cwd: string) {
	const session = recordSession("claude", sessionId, cwd);
	if (!session) return "";
	const store = new DeliveryStore();
	try {
		const candidates = store
			.list()
			.filter(
				({ config, journal }) =>
					config.harness === "claude" &&
					config.threadId === sessionId &&
					config.serverUrl === session.serverUrl &&
					config.enabled &&
					journal.pending &&
					Date.now() - journal.lastWakeAt >= 30_000,
			);
		if (!candidates.length) return "";
		return await withAgentRuntime(async (runtime) => {
			const outputs: string[] = [];
			for (const { config } of candidates) {
				assertSessionRoute(config, session);
				const batch = await claimAuthorizedClaudeBatch(store, config, runtime);
				if (!batch) continue;
				outputs.push(
					`${deliveryOutput(config, batch)}\nAfter reading and handling this batch, acknowledge it with yello service acknowledge ${config.name} --batch ${batch.batchId}. Acknowledgment only advances the delivery checkpoint. Until acknowledged, this batch can be delivered again.`,
				);
			}
			return outputs.join("\n\n");
		});
	} finally {
		store.close();
	}
}

export function acknowledgeClaude(name: string, batchId: string) {
	const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
	if (!sessionId || process.env.CODEX_THREAD_ID)
		throw new CliError("Acknowledge from the owning Claude Code session.", "session_required");
	const target = resolveAgentTarget();
	const store = new DeliveryStore();
	try {
		return store.transaction(() => {
			const { config, journal } = store.get(name);
			if (
				config.harness !== "claude" ||
				config.threadId !== sessionId ||
				config.sessionKey !== target.key ||
				config.serverUrl !== getServerUrl()
			)
				throw new CliError("Acknowledge from the owning Claude Code session.", "session_route_changed");
			assertSavedRoute(config);
			if (!journal.pending || journal.pending.batchId !== batchId || !journal.lastWakeAt)
				throw new CliError("Batch does not match a delivered pending batch.", "batch_mismatch");
			journal.nextSeqNum = journal.pending.nextSeqNum;
			journal.pending = null;
			journal.lastError = undefined;
			store.saveJournal(name, journal);
			return { connection: name, nextSeqNum: journal.nextSeqNum };
		});
	} finally {
		store.close();
	}
}

function isCollectionTransient(error: unknown) {
	return (
		isTransientError(error) || (error instanceof DOMException && ["TimeoutError", "AbortError"].includes(error.name))
	);
}
function recordClaudeFailure(store: DeliveryStore, name: string, error: unknown) {
	const { journal } = store.get(name);
	journal.lastError = error instanceof CliError ? error.code : "event_collection_failed";
	store.saveJournal(name, journal);
	if (!isCollectionTransient(error)) store.setEnabled(name, false);
}
