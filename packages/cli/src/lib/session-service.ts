import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { FileAgentStorage } from "./agent-storage";
import { HttpDeliveryClient } from "./delivery/client";
import { CodexAdapter } from "./delivery/codex";
import { WORKER_START_WAIT_MS, WORKER_STOP_WAIT_MS } from "./delivery/constants";
import { DeliveryFailure, disposition, failureCode, failureMessage } from "./delivery/errors";
import { claudeConfiguration, startCodexWorker } from "./delivery/setup";
import { type DeliveryEvidence, deliveryState } from "./delivery/status";
import type { Endpoint, Receiver } from "./delivery/types";
import { selectedAgentHandle } from "./identity";
import { CliError } from "./json-output";
import { hooksInstalled } from "./native-integration";
import { type AgentRuntime, getServerUrl, requireAgentRuntime, requireNamedAgentRuntime } from "./runtime";
import { resolveSessionContext, type SessionContext } from "./session-context";
import { openSessions, type SessionStore } from "./session-store";
import type { ReceivePreference, SessionAssignment } from "./session-types";

export function receivePreference(value?: string): ReceivePreference | undefined {
	if (value === undefined || value === "auto" || value === "manual" || value === "paused") return value;
	throw new CliError("Use --receive auto, paused, or manual.", "invalid_arguments");
}

export function intendedEndpoint(context: SessionContext, socket?: string): Endpoint | undefined {
	if (context.harness === "standalone") return undefined;
	if (context.harness === "claude") return { harness: "claude", sessionId: context.sessionId };
	const path =
		socket ?? join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "app-server-control/app-server-control.sock");
	if (!isAbsolute(path)) throw new CliError("Codex socket must be an absolute path.", "codex_socket_invalid");
	return { harness: "codex", threadId: context.sessionId, socketPath: canonicalSocketPath(path) };
}

/** Bun on macOS cannot realpath a socket, so directories and final symlinks are resolved separately. */
function canonicalSocketPath(path: string): string {
	let current = path;
	for (let hop = 0; hop < 40; hop++) {
		let existing = current;
		let suffix = "";
		let entry = lstatSync(existing, { throwIfNoEntry: false });
		while (!entry) {
			suffix = join(basename(existing), suffix);
			existing = dirname(existing);
			entry = lstatSync(existing, { throwIfNoEntry: false });
		}
		if (!entry.isSymbolicLink()) return join(realpathSync(dirname(existing)), basename(existing), suffix);
		current = resolve(dirname(existing), readlinkSync(existing), suffix);
	}
	throw new CliError("The Codex socket path contains too many symbolic links.", "codex_socket_invalid");
}

type SelectionOptions = { preference?: ReceivePreference; endpoint?: Endpoint; replay?: boolean };

export async function selectSession(
	handle: string,
	options: { receive?: string; socket?: string; replay?: boolean } = {},
) {
	if (selectedAgentHandle())
		throw new CliError("agent use takes the identity as its argument. Omit --as.", "invalid_arguments");
	const context = resolveSessionContext();
	const preference = receivePreference(options.receive);
	const sessions = openSessions();
	let runtime: AgentRuntime | undefined;
	try {
		const previous = sessions.get(context.key, getServerUrl());
		const endpoint =
			!options.socket && previous?.receiverId
				? sessions.receivers.get(previous.receiverId).receiver.endpoint
				: intendedEndpoint(context, options.socket);
		if ((preference ?? previous?.preference ?? "auto") === "auto" && !endpoint)
			throw new CliError(
				"Automatic delivery is unavailable for this context. Use agent use <owner/agent> --receive manual.",
				"delivery_unsupported",
			);
		runtime = await requireNamedAgentRuntime(handle);
		const assignment = await selectAuthorized(sessions, context, runtime, {
			preference,
			endpoint,
			replay: options.replay,
		});
		return await sessionStatus(sessions, context, runtime.serverUrl, assignment);
	} finally {
		runtime?.auth.destroy();
		sessions.close();
	}
}

async function preflightEndpoint(endpoint: Endpoint | undefined, preference: ReceivePreference) {
	if (preference !== "auto" || endpoint?.harness !== "codex" || !existsSync(endpoint.socketPath)) return;
	try {
		await CodexAdapter.preflight(endpoint.threadId, endpoint.socketPath);
	} catch (error) {
		// An unreachable socket or a thread that cannot be pushed to is served at turn boundaries; the worker records which.
		if (disposition(error) !== "retry" && failureCode(error) !== "delivery_unsupported") throw error;
	}
}

export async function selectAuthorized(
	sessions: SessionStore,
	context: SessionContext,
	runtime: AgentRuntime,
	options: SelectionOptions,
) {
	const preference = options.preference ?? sessions.get(context.key, runtime.serverUrl)?.preference ?? "auto";
	await preflightEndpoint(options.endpoint, preference);
	const selection = {
		context,
		serverUrl: runtime.serverUrl,
		identityId: runtime.agent.id,
		runtimeId: runtime.authAgentId,
		handle: runtime.agent.handle,
		...options,
	};
	let setup = sessions.select(selection);
	// The previous worker was signalled; wait only for it to release the endpoint, never for a model turn.
	for (
		const deadline = Date.now() + WORKER_STOP_WAIT_MS;
		setup.assignment.state === "switching" && Date.now() < deadline;
	) {
		await Bun.sleep(100);
		setup = sessions.select(selection);
	}
	if (setup.assignment.state === "switching")
		throw new CliError(
			"The previous delivery worker is still stopping. Retry agent use to finish the switch.",
			"identity_switch_pending",
		);
	try {
		await setupDelivery(sessions, setup.assignment, runtime, setup.initialization);
	} finally {
		setup.initialization?.release();
	}
	const current = sessions.get(context.key, runtime.serverUrl);
	if (current?.revision !== setup.assignment.revision)
		throw new CliError("The assignment changed during setup. Inspect agent status.", "assignment_changed");
	return current;
}

/** Discover the receiver's chats once under the setup lock; later selections only re-check credentials. */
async function initializeJournal(
	store: SessionStore["receivers"],
	receiver: Receiver,
	revision: string,
	client: HttpDeliveryClient,
	initialization?: ReturnType<SessionStore["select"]>["initialization"],
) {
	if (!initialization || store.get(receiver.id).initialDone) return client.check();
	const routeRevision = store.get(receiver.id).routeRevision;
	for await (const event of client.subscribe(store.subscriptionRequest(receiver.id))) {
		if (!store.recordStreamEvent(receiver.id, initialization.owner, event, Date.now(), revision, routeRevision))
			throw new CliError("Delivery setup was paused or its assignment changed.", "assignment_changed");
		if (event.type === "initialized") return;
	}
}

/** The identity stays selected when delivery setup fails; only the receiver reports it. */
function reportSetupFailure(store: SessionStore["receivers"], receiver: Receiver, error: unknown) {
	if (!store.isAssigned(receiver) || !store.get(receiver.id).enabled) return;
	store.disconnect(receiver.id);
	const status = { code: failureCode(error), message: failureMessage(error) };
	if (disposition(error) === "stop") store.disable(receiver.id, { state: "needs_attention", ...status });
	else store.status(receiver.id, { state: "retrying", ...status });
}

async function setupDelivery(
	sessions: SessionStore,
	assignment: SessionAssignment,
	runtime: AgentRuntime,
	initialization?: ReturnType<SessionStore["select"]>["initialization"],
) {
	if (assignment.preference !== "auto" || !assignment.receiverId) return;
	const store = sessions.receivers;
	const { receiver } = store.get(assignment.receiverId);
	const client = new HttpDeliveryClient(receiver, runtime.auth);
	try {
		await initializeJournal(store, receiver, assignment.revision, client, initialization);
		initialization?.release();
		store.assertAssigned(receiver.id, assignment.revision);
		await connectNative(store, receiver);
	} catch (error) {
		reportSetupFailure(store, receiver, error);
	} finally {
		client.close();
	}
}

/** Start the push path when it is available; turn-boundary hooks serve the receiver regardless. */
async function connectNative(store: SessionStore["receivers"], receiver: Receiver) {
	if (store.worker(receiver.id)?.running) return;
	if (receiver.endpoint.harness === "claude") {
		claudeConfiguration(receiver);
		store.status(receiver.id, {
			state: "idle",
			code: "claude_channel_available",
			message:
				"Hooks deliver at turn boundaries. For wake-ups while idle, resume Claude with resumeCommand (channel availability depends on version and organization policy).",
		});
		return;
	}
	if (!existsSync(receiver.endpoint.socketPath)) {
		store.status(receiver.id, {
			state: "idle",
			code: "codex_socket_unavailable",
			message:
				"Hooks deliver at turn boundaries. For wake-ups while idle, start Codex with its app-server control socket or pass --socket.",
		});
		return;
	}
	await startCodexWorker(receiver.id);
	for (
		const deadline = Date.now() + WORKER_START_WAIT_MS;
		Date.now() < deadline && !store.worker(receiver.id)?.running;
	)
		await Bun.sleep(50);
}

/** Which of the identity's chats this receiver handles: the default set, plus explicit routes to it. */
export function routedChats(store: SessionStore["receivers"], receiver: Receiver) {
	return {
		default: store.defaultReceiver(receiver.serverUrl, receiver.identityId) === receiver.id,
		routed: store
			.routes(receiver.serverUrl, receiver.identityId)
			.filter((route) => route.receiverId === receiver.id)
			.map((route) => route.chatId),
	};
}

export async function sessionStatus(
	sessions: SessionStore,
	context = resolveSessionContext(),
	serverUrl = getServerUrl(),
	selected?: SessionAssignment,
) {
	const assignment = selected ?? sessions.get(context.key, serverUrl);
	if (!assignment)
		return { context, serverUrl, identity: { state: "unassigned" }, delivery: { state: "needs_setup" } };
	const storage = new FileAgentStorage();
	const record = storage
		.listIdentities(serverUrl)
		.find((record) => record.profileId === assignment.identityId && record.agentId === assignment.runtimeId);
	const credentials = !!record && !!(await storage.getAgentConnection(assignment.runtimeId));
	const store = sessions.receivers;
	const id = assignment.receiverId;
	const evidence: DeliveryEvidence = {
		assignment,
		credentials,
		hooksInstalled: context.harness !== "standalone" && hooksInstalled(context.harness),
		state: id ? store.get(id) : null,
		worker: id ? store.worker(id) : null,
		connection: id ? store.connection(id) : null,
		head: id ? store.head(id) : null,
		now: Date.now(),
	};
	return {
		context,
		serverUrl,
		identity: {
			state: credentials ? assignment.state : "needs_attention",
			id: assignment.identityId,
			handle: record?.handle ?? assignment.handle,
			runtimeId: assignment.runtimeId,
			revision: assignment.revision,
			...(credentials ? {} : { code: "missing_credentials" }),
		},
		delivery: describeDelivery(store, evidence),
	};
}

function describeDelivery(store: SessionStore["receivers"], evidence: DeliveryEvidence) {
	const { assignment, state, worker, connection, head } = evidence;
	const id = assignment.receiverId;
	const channel =
		state?.receiver.endpoint.harness === "claude" && assignment.preference === "auto" && !worker?.running;
	return {
		preference: assignment.preference,
		state: deliveryState(evidence),
		receiverId: id,
		hooksInstalled: evidence.hooksInstalled,
		connection,
		head,
		worker,
		queued: id ? store.depth(id) : 0,
		...(state ? { chats: routedChats(store, state.receiver) } : {}),
		...(state?.status.code ? { code: state.status.code, message: state.status.message } : {}),
		...(channel && state ? claudeConfiguration(state.receiver, false) : {}),
	};
}

/** Receiver controls cannot create a second authority for identity selection. */
export async function changeReceiverPreference(id: string, preference: "auto" | "paused") {
	const sessions = openSessions();
	try {
		const receiver = sessions.receivers.assertAssigned(id);
		const context = resolveSessionContext();
		if (context.key !== receiver.assignment.contextKey)
			throw new CliError("This receiver belongs to another execution context.", "receiver_session_mismatch");
		const assignment = sessions.get(context.key, receiver.serverUrl);
		if (!assignment) throw new CliError("This context has no assigned identity.", "session_unassigned");
		if (preference === "paused") sessions.setPreference(context.key, receiver.serverUrl, preference);
		else {
			if (receiver.serverUrl !== getServerUrl())
				throw new CliError(
					"Set YELLO_SERVER_URL to this receiver's server before resuming delivery.",
					"receiver_server_mismatch",
				);
			const runtime = await requireAgentRuntime({}, { kind: "agent-session", key: context.key, source: "context" });
			try {
				if (runtime.agent.id !== assignment.identityId || runtime.authAgentId !== assignment.runtimeId)
					throw new CliError(
						"The saved runtime changed. Select the replacement explicitly with agent use.",
						"identity_mismatch",
					);
				await selectAuthorized(sessions, context, runtime, { preference, endpoint: receiver.endpoint });
			} finally {
				runtime.auth.destroy();
			}
		}
		return await sessionStatus(sessions, context, receiver.serverUrl);
	} finally {
		sessions.close();
	}
}

export { DeliveryFailure };
