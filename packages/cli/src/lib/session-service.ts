import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { FileAgentStorage } from "./agent-storage";
import { HttpDeliveryClient } from "./delivery/client";
import { CodexAdapter } from "./delivery/codex";
import { claudeConfiguration, startCodexWorker } from "./delivery/setup";
import type { Endpoint, Receiver } from "./delivery/types";
import { selectedAgentHandle } from "./identity";
import { CliError } from "./json-output";
import { type AgentRuntime, getServerUrl, requireAgentRuntime, requireNamedAgentRuntime } from "./runtime";
import { resolveSessionContext, type SessionContext, supportsAutomaticDelivery } from "./session-context";
import { endpointMatches, openSessions, type SessionStore } from "./session-store";
import type { ReceivePreference, SessionAssignment } from "./session-types";

export function receivePreference(value?: string): ReceivePreference | undefined {
	if (value === undefined || value === "auto" || value === "manual" || value === "paused") return value;
	throw new CliError("Use --receive auto, paused, or manual.", "invalid_arguments");
}

export function intendedEndpoint(context: SessionContext, socket?: string): Endpoint | undefined {
	if (!supportsAutomaticDelivery(context)) return undefined;
	if (context.harness === "codex") {
		const configuredPath =
			socket ??
			join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "app-server-control/app-server-control.sock");
		if (!isAbsolute(configuredPath))
			throw new CliError("Codex socket must be an absolute path.", "codex_socket_invalid");
		return {
			harness: "codex",
			threadId: context.sessionId,
			socketPath: canonicalSocketPath(configuredPath),
		};
	}
	if (context.harness === "claude") return { harness: "claude", sessionId: context.sessionId };
}

function canonicalSocketPath(path: string): string {
	// Bun 1.4 on macOS cannot realpath a Unix socket. Resolve directories and final symlinks separately.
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

export async function selectSession(
	handle: string,
	options: { receive?: string; socket?: string; replay?: boolean } = {},
) {
	if (selectedAgentHandle())
		throw new CliError("agent use takes the identity as its argument. Omit --as.", "invalid_arguments");
	const context = resolveSessionContext();
	const preference = receivePreference(options.receive);
	const sessions = openSessions();
	const previous = sessions.get(context.key, getServerUrl());
	const endpoint =
		!options.socket && previous?.receiverId
			? sessions.receivers.get(previous.receiverId).receiver.endpoint
			: intendedEndpoint(context, options.socket);
	let runtime: AgentRuntime | undefined;
	try {
		if (
			(preference ?? previous?.preference ?? "auto") === "auto" &&
			(!endpoint || sessions.receivers.nativeChild(context.key))
		)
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

type SelectionOptions = { preference?: ReceivePreference; endpoint?: Endpoint; replay?: boolean };

async function preflightEndpoint(endpoint: Endpoint | undefined, preference: ReceivePreference) {
	if (preference !== "auto" || endpoint?.harness !== "codex" || !existsSync(endpoint.socketPath)) return;
	try {
		await CodexAdapter.preflight(endpoint.threadId, endpoint.socketPath);
	} catch (error) {
		if (!(error instanceof CliError) || error.code !== "codex_unavailable") throw error;
	}
}

function adoptLegacy(sessions: SessionStore, context: SessionContext, runtime: AgentRuntime) {
	if (sessions.get(context.key, runtime.serverUrl)) return;
	const legacy = sessions.receivers
		.list()
		.filter(
			({ receiver }) =>
				!receiver.assignment &&
				receiver.serverUrl === runtime.serverUrl &&
				endpointMatches(context, receiver.endpoint),
		);
	if (
		legacy.some(
			({ receiver }) => receiver.identityId === runtime.agent.id && receiver.runtimeId === runtime.authAgentId,
		)
	) {
		sessions.importLegacy({
			context,
			serverUrl: runtime.serverUrl,
			identityId: runtime.agent.id,
			runtimeId: runtime.authAgentId,
			handle: runtime.agent.handle,
		});
	} else if (legacy.some(({ enabled }) => enabled)) {
		throw new CliError(
			"Disable the existing legacy receiver before selecting another identity.",
			"session_migration_conflict",
		);
	}
}

async function connectNative(sessions: SessionStore, receiver: Receiver) {
	const store = sessions.receivers;
	if (store.worker(receiver.id)?.running) return;
	if (receiver.endpoint.harness === "claude") {
		claudeConfiguration(receiver);
		store.status(receiver.id, {
			state: "needs_setup",
			code: "claude_channel_required",
			message:
				"Attach the Yello channel using resumeCommand. Channel availability depends on Claude version and organization policy.",
		});
		return;
	}
	if (!existsSync(receiver.endpoint.socketPath)) {
		store.status(receiver.id, {
			state: "needs_setup",
			code: "codex_unavailable",
			message:
				"The existing Codex control socket is unavailable. Open a supported native session or run agent use with its --socket path.",
		});
		return;
	}
	await startCodexWorker(receiver.id);
	// Wait only for process ownership, never for a model turn or probe receipt.
	for (let attempt = 0; attempt < 10 && !store.worker(receiver.id)?.running; attempt++) await Bun.sleep(100);
}

async function initializeDelivery(
	sessions: SessionStore,
	assignment: SessionAssignment,
	client: HttpDeliveryClient,
	owner?: string,
) {
	if (!assignment.receiverId) return;
	const store = sessions.receivers;
	const { receiver } = store.get(assignment.receiverId);
	if (!owner || store.get(receiver.id).initialDone) {
		await client.check();
		return;
	}
	for await (const event of client.subscribe(store.subscriptionRequest(receiver.id))) {
		if (!store.recordStreamEvent(receiver.id, owner, event, Date.now(), assignment.revision))
			throw new CliError("Delivery setup was paused or its assignment changed.", "assignment_changed");
		if (event.type === "initialized") break;
	}
}

async function setupDelivery(
	sessions: SessionStore,
	assignment: SessionAssignment,
	runtime: AgentRuntime,
	initialization?: ReturnType<SessionStore["selectForSetup"]>["initialization"],
) {
	if (assignment.preference !== "auto" || !assignment.receiverId) return;
	const store = sessions.receivers;
	const receiver = store.get(assignment.receiverId).receiver;
	const client = new HttpDeliveryClient(receiver, runtime.auth);
	try {
		await initializeDelivery(sessions, assignment, client, initialization?.owner);
		initialization?.release();
		store.assertAssigned(receiver.id, assignment.revision);
		await connectNative(sessions, receiver);
	} catch (error) {
		// Identity remains committed when native setup fails.
		if (store.isAssigned(receiver) && store.get(receiver.id).enabled) {
			store.disconnect(receiver.id);
			store.status(receiver.id, {
				state: "needs_attention",
				code: error instanceof CliError ? error.code : "delivery_setup_failed",
				message: error instanceof Error ? error.message : String(error),
			});
		}
	} finally {
		client.close();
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
	if (options.endpoint) adoptLegacy(sessions, context, runtime);
	let setup = sessions.selectForSetup(selection);
	let { assignment } = setup;
	// Dispatch fences itself on the durable switching state. Wait only for worker release, never model receipt.
	for (let attempt = 0; assignment.state === "switching" && attempt < 20; attempt++) {
		await Bun.sleep(100);
		setup = sessions.selectForSetup(selection);
		assignment = setup.assignment;
	}
	if (assignment.state === "switching")
		throw new CliError(
			"The previous delivery worker is stopping. Retry agent use to finish the identity switch.",
			"identity_switch_pending",
		);
	try {
		await setupDelivery(sessions, assignment, runtime, setup.initialization);
	} finally {
		setup.initialization?.release();
	}
	const current = sessions.get(context.key, runtime.serverUrl);
	if (current?.revision !== assignment.revision)
		throw new CliError("The assignment changed during setup. Inspect agent status.", "assignment_changed");
	if (current.state === "switching")
		throw new CliError("Complete the pending identity switch with agent use.", "identity_switch_pending");
	return current;
}

function deliveryEvidence(sessions: SessionStore, id: string | null) {
	const store = sessions.receivers;
	if (!id) return { state: null, worker: null, connection: null, pending: null, pendingCount: 0 };
	return {
		state: store.get(id),
		worker: store.worker(id),
		connection: store.connection(id),
		pending: store.pending(id),
		pendingCount:
			store.db.query<{ count: number }, [string]>("SELECT count(*) AS count FROM inbox WHERE receiver_id=?").get(id)
				?.count ?? 0,
	};
}

function deliveryState(
	assignment: SessionAssignment,
	credentials: boolean,
	evidence: ReturnType<typeof deliveryEvidence>,
) {
	if (assignment.preference !== "auto") return "offline";
	if (!credentials) return "needs_attention";
	const { state, worker, connection } = evidence;
	if (state?.status.state === "needs_attention" || state?.status.state === "needs_setup") return state.status.state;
	if (!worker?.running) return "offline";
	if (!connection?.active || state?.status.state === "retrying") return "connecting";
	if (
		assignment.state === "active" &&
		state?.enabled &&
		state.initialDone &&
		state.scanAt > Date.now() - 60_000 &&
		connection.verifiedAt
	)
		return "ready";
	return "verifying";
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
	const evidence = deliveryEvidence(sessions, assignment.receiverId);
	const { state, worker, connection, pending, pendingCount } = evidence;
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
		delivery: {
			preference: assignment.preference,
			state: deliveryState(assignment, credentials, evidence),
			receiverId: assignment.receiverId,
			connection,
			pending,
			worker,
			pendingCount,
			...(state?.status.code ? { code: state.status.code, message: state.status.message } : {}),
			...(state?.receiver.endpoint.harness === "claude" && assignment.preference === "auto" && !worker?.running
				? claudeConfiguration(state.receiver, false)
				: {}),
		},
	};
}

/** Receiver controls cannot create a second authority for identity selection. */
export async function changeReceiverPreference(id: string, preference: "auto" | "paused") {
	const sessions = openSessions();
	try {
		const receiver = sessions.receivers.assertAssigned(id);
		if (!receiver.assignment) {
			if (preference === "paused") {
				sessions.receivers.disable(id);
				return { receiverId: id, preference };
			}
			throw new CliError(
				"Select this receiver's identity with agent use to migrate its session before resuming.",
				"session_migration_required",
			);
		}
		const context = resolveSessionContext();
		if (context.key !== receiver.assignment.contextKey)
			throw new CliError("This receiver belongs to another execution context.", "receiver_session_mismatch");
		const assignment = sessions.get(context.key, receiver.serverUrl);
		if (!assignment) throw new CliError("This context has no assigned identity.", "session_unassigned");
		if (preference === "auto") {
			if (receiver.serverUrl !== getServerUrl())
				throw new CliError(
					"Set YELLO_SERVER_URL to this receiver's server before resuming delivery.",
					"receiver_server_mismatch",
				);
			const runtime = await requireAgentRuntime(
				{},
				{ kind: "agent-session", key: context.key, source: context.source },
			);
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
		} else sessions.setPreference(context.key, receiver.serverUrl, preference);

		return await sessionStatus(sessions, context, receiver.serverUrl);
	} finally {
		sessions.close();
	}
}
