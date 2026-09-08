import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CliError } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";
import { claudeContext } from "@/lib/session-context";
import { openSessions, type SessionStore } from "@/lib/session-store";
import { acknowledgeEvent, readEvent } from "./actions";
import { ClaudeAdapter, type ReceiptSelector } from "./claude";
import { TICK_IDLE_MS } from "./constants";
import { ReceiverEngine, wait } from "./engine";
import { DeliveryFailure, failureMessage } from "./errors";
import { type Credentials, credentials } from "./runtime";
import { eligibleReceiver } from "./turn-boundary";

type Attached = {
	id: string;
	revision: string;
	lock: ReturnType<SessionStore["receivers"]["acquire"]>;
	runtime: Credentials;
	engine: ReceiverEngine;
};

async function attach(
	sessions: SessionStore,
	id: string,
	revision: string,
	adapter: ClaudeAdapter,
): Promise<Attached | null> {
	const store = sessions.receivers;
	let lock: Attached["lock"] | undefined;
	let runtime: Credentials | undefined;
	try {
		lock = store.acquire(id, "channel");
		runtime = await credentials(store.get(id).receiver);
		return {
			id,
			revision,
			lock,
			runtime,
			engine: new ReceiverEngine(store, id, lock.owner, runtime.client, adapter),
		};
	} catch (error) {
		runtime?.close();
		lock?.release();
		if (!(error instanceof DeliveryFailure && error.code === "receiver_locked"))
			store.status(id, { state: "needs_attention", message: failureMessage(error) });
		return null;
	}
}

/**
 * One MCP transport per Claude main session, launched by Claude Code with `CLAUDE_CODE_SESSION_ID` set.
 * The channel follows assignment changes without restarting Claude.
 */
export async function serveSessionChannel() {
	const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
	if (!sessionId)
		throw new CliError(
			"hook channel must be launched by Claude Code as an MCP server; CLAUDE_CODE_SESSION_ID is missing.",
			"session_integration_required",
		);
	const context = claudeContext(sessionId);
	const serverUrl = getServerUrl();
	const sessions = openSessions();
	const store = sessions.receivers;
	const abort = new AbortController();
	const stop = () => abort.abort();
	let attached: Attached | null = null;
	const release = () => {
		if (!attached) return;
		store.disconnect(attached.id);
		attached.engine.close();
		attached.runtime.close();
		attached.lock.release();
		attached = null;
	};
	const target = (selector: ReceiptSelector) => {
		const eligible = eligibleReceiver(sessions, context, serverUrl);
		if (!eligible || selector.receiverId !== eligible.receiverId)
			throw new DeliveryFailure(
				"This event belongs to an earlier session or assignment. Reconnect the Yello channel after clearing Claude.",
				"assignment_changed",
				"stop",
			);
		return eligible.receiverId;
	};
	const adapter = new ClaudeAdapter({
		closed: stop,
		read: (batchId, selector) => readEvent(store, target(selector), batchId, selector, context),
		acknowledge: async (batchId, selector) => acknowledgeEvent(store, target(selector), batchId, selector, context),
	});
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	process.stdin.once("end", stop);
	try {
		await adapter.attach(new StdioServerTransport());
		while (!abort.signal.aborted) {
			const eligible = eligibleReceiver(sessions, context, serverUrl);
			if (attached && attached.revision !== eligible?.assignment.revision) release();
			if (eligible && !attached)
				attached = await attach(sessions, eligible.receiverId, eligible.assignment.revision, adapter);
			const delay = attached ? await attached.engine.tick() : TICK_IDLE_MS;
			await wait(Math.max(50, Math.min(delay, TICK_IDLE_MS)), abort.signal);
		}
	} finally {
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
		process.stdin.removeListener("end", stop);
		release();
		await adapter.close();
		sessions.close();
	}
}
