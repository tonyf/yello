import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { getServerUrl } from "@/lib/runtime";
import { claudeContext } from "@/lib/session-context";
import { openSessions, type SessionStore } from "@/lib/session-store";
import type { SessionAssignment } from "@/lib/session-types";
import { readEvent, receiveEvent } from "./actions";
import { ClaudeAdapter, type ReceiptSelector } from "./claude";
import { CHANNEL_CONTROL_POLL_MS, CHANNEL_REATTACH_DELAY_MS, WORKER_POLL_MS } from "./constants";
import { ReceiverEngine } from "./engine";
import { DeliveryFailure } from "./errors";
import { credentials } from "./runtime";

function eligibleAssignment(sessions: SessionStore, contextKey: string, serverUrl: string) {
	const assignment = sessions.get(contextKey, serverUrl);
	if (!sessions.receivers.nativeContextCurrent(contextKey, process.ppid)) {
		if (assignment?.receiverId)
			sessions.receivers.status(assignment.receiverId, {
				state: "needs_setup",
				code: "claude_session_changed",
				message: "Claude's main session changed. Reconnect the Yello MCP channel for this session.",
			});
		return null;
	}
	if (assignment?.state !== "active" || assignment.preference !== "auto" || !assignment.receiverId) return null;
	return sessions.receivers.get(assignment.receiverId).enabled
		? { ...assignment, receiverId: assignment.receiverId }
		: null;
}

async function attachReceiver(
	sessions: SessionStore,
	assignment: SessionAssignment & { receiverId: string },
	adapter: ClaudeAdapter,
) {
	const store = sessions.receivers;
	let lock: ReturnType<typeof store.acquire> | undefined;
	let runtime: Awaited<ReturnType<typeof credentials>> | undefined;
	try {
		lock = store.acquire(assignment.receiverId);
		runtime = await credentials(store.get(assignment.receiverId).receiver);
		return {
			id: assignment.receiverId,
			revision: assignment.revision,
			lock,
			runtime,
			engine: new ReceiverEngine(store, assignment.receiverId, lock.owner, runtime.client, adapter),
		};
	} catch (error) {
		runtime?.client.close();
		runtime?.auth.destroy();
		lock?.release();
		if (!(error instanceof DeliveryFailure && error.code === "receiver_locked"))
			store.status(assignment.receiverId, {
				state: "needs_attention",
				message: error instanceof Error ? error.message : String(error),
			});
	}
}

/** One native MCP transport per main session. Assignments can change without restarting Claude. */
export async function serveSessionChannel() {
	// Claude Code supplies this at stdio MCP startup; it stays tied to that process's session.
	// https://code.claude.com/docs/en/env-vars#claude-code-session-id
	const sessionId = process.env.CLAUDE_CODE_SESSION_ID;
	if (!sessionId)
		throw new DeliveryFailure(
			"The Yello channel must be started by Claude Code as a stdio MCP server. Resume Claude with the channel configuration from agent use.",
			"claude_channel_required",
			"stop",
		);
	const context = claudeContext(sessionId);
	const serverUrl = getServerUrl();
	const sessions = openSessions();
	const store = sessions.receivers;
	const abort = new AbortController();
	const stop = () => {
		abort.abort();
		attached?.engine.close();
	};
	let attached: Awaited<ReturnType<typeof attachReceiver>>;
	const release = () => {
		if (!attached) return;
		store.disconnect(attached.id);
		attached.engine.close();
		attached.runtime.auth.destroy();
		attached.lock.release();
		attached = undefined;
	};
	const requireTarget = (selector: ReceiptSelector) => {
		const assignment = sessions.get(context.key, serverUrl);
		if (
			!assignment?.receiverId ||
			selector.receiverId !== assignment.receiverId ||
			!store.nativeContextCurrent(context.key, process.ppid)
		)
			throw new DeliveryFailure(
				"This event belongs to an earlier session or assignment. Reconnect the Yello MCP channel after clearing Claude.",
				"assignment_changed",
				"stop",
			);
		return assignment.receiverId;
	};
	const adapter = new ClaudeAdapter({
		closed: stop,
		read: (batchId, selector) => readEvent(store, requireTarget(selector), batchId, selector, context),
		acknowledge: (batchId, selector) => receiveEvent(store, requireTarget(selector), batchId, selector, context),
	});
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	process.stdin.once("end", stop);
	// Watch assignment changes while tick awaits network I/O. Keep Claude's shared MCP transport alive.
	const control = setInterval(() => {
		if (attached && attached.revision !== eligibleAssignment(sessions, context.key, serverUrl)?.revision)
			attached.engine.close();
	}, CHANNEL_CONTROL_POLL_MS);
	try {
		await adapter.attach(new StdioServerTransport());
		while (!abort.signal.aborted) {
			const assignment = eligibleAssignment(sessions, context.key, serverUrl);
			if (attached && attached.revision !== assignment?.revision) release();
			if (assignment && !attached) attached = await attachReceiver(sessions, assignment, adapter);
			const delay = attached ? await attached.engine.tick() : CHANNEL_REATTACH_DELAY_MS;
			await Bun.sleep(Math.max(50, Math.min(delay, WORKER_POLL_MS)));
		}
	} finally {
		clearInterval(control);
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
		process.stdin.removeListener("end", stop);
		release();
		await adapter.close();
		sessions.close();
	}
}
