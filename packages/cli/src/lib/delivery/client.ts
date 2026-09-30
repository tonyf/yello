import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { FileAgentStorage } from "@/lib/agent-storage";
import { parseRetryAfter } from "@/lib/api";
import { cliCommand } from "@/lib/current-cli";
import { readSupervisor, supervisorIsLive } from "@/lib/hooks/codex-supervisor-state";
import { codexTransportEndpoint } from "@/lib/hooks/host-connection";
import { readRegistration } from "@/lib/hooks/registration";
import { inspectStartupStatus } from "@/lib/hooks/startup-status";
import { resolveAgentTarget } from "@/lib/identity";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { getServerUrl } from "@/lib/runtime";
import type { AgentRuntime } from "@/lib/runtime";
import { assignedAgent, unassignedSessionError } from "@/lib/session-auth";
import { resolveSessionContext, standaloneSession, type SessionContext } from "@/lib/session-context";
import { CODEX_DELIVERY_UNAVAILABLE, requireCodexEndpoint } from "./codex-host";
import { deliveryIdentity } from "./identity";

type LocalRuntime = Pick<AgentRuntime, "serverUrl" | "authAgentId" | "assertCurrent"> & {
	agent: Pick<AgentRuntime["agent"], "id" | "handle">;
};

/** Status must remain available while the remote identity endpoint is unavailable. */
export async function nativeDeliveryStatus(payload: { chat?: string; offset: number }) {
	const storage = new FileAgentStorage();
	const serverUrl = getServerUrl();
	const { target, context } = assignedAgent(resolveAgentTarget(), serverUrl, storage);
	const binding = storage.getBinding(target, serverUrl);

	if (!binding && target.kind === "agent-session") throw unassignedSessionError(storage, target.key);

	if (!binding?.profileId || !binding.handle)
		throw new CliError("Select this session's identity before checking delivery.", "native_binding_mismatch");

	const runtime: LocalRuntime = {
		serverUrl,
		authAgentId: binding.agentId,
		agent: { id: binding.profileId, handle: binding.handle },
		assertCurrent: () => storage.assertSelectionCurrent(target, serverUrl, binding, context),
	};

	const data = await localDeliveryRequest("status", payload, runtime).catch(async (cause) => {
		if (!(cause instanceof CliError)) throw cause;
		const error = await deliveryStatusError(cause);

		if (!["codex_delivery_unavailable", "codex_daemon_required"].includes(error.code)) throw error;

		return {
			state: "needs_action",
			connection: "disconnected",
			code: error.code,
			warnings: [{ code: error.code, message: error.message }],
		};
	});

	runtime.assertCurrent();

	return { data, meta: { serverUrl, agentId: runtime.agent.id, handle: runtime.agent.handle } };
}

/** Explicit identity selection need not have an automatic-startup record. Probe without attaching. */
async function deliveryStatusError(error: CliError) {
	if (error.code !== "native_attachment_required") return error;
	const context = nativeContext();

	if (context.harness !== "codex") return error;
	const socket = process.env.YELLO_CODEX_NATIVE_SOCKET;

	try {
		await codexTransportEndpoint(
			context.key.slice(6),
			socket === undefined ? undefined : resolve(socket),
			AbortSignal.timeout(10000),
		);
	} catch (cause) {
		if (!(cause instanceof CliError)) throw cause;

		return cause;
	}

	return error;
}

export async function localDeliveryRequest<T>(
	action: string,
	payload: T,
	runtime?: LocalRuntime,
	context?: SessionContext,
	effect?: { dispatched(): void; committed(result: z.infer<ReturnType<typeof z.json>>): void },
) {
	runtime?.assertCurrent();

	// Explicit host callers must never inherit another session's manual coordinator.
	const manualSocket = context ? undefined : process.env.YELLO_DELIVERY_SOCKET,
		manualToken = context ? undefined : process.env.YELLO_DELIVERY_TOKEN;

	let socket: string,
		token: string,
		path = action;

	let scope: Partial<ReturnType<typeof nativeEndpoint>["scope"]> = {};

	if (manualSocket || manualToken) {
		if (!manualSocket || !manualToken)
			throw new CliError(
				"The manual coordinator socket and token are both required.",
				"delivery_coordinator_required",
			);
		socket = manualSocket;
		token = manualToken;
	} else {
		const health = supervisorHealth(runtime, context);

		if (health) {
			if (action === "status") return health;
			throw new CliError(
				"Native delivery is recovering. Inspect delivery status before retrying.",
				"delivery_initializing",
				undefined,
				health,
			);
		}

		({ socket, token, path, scope } = nativeEndpoint(action, runtime, context));
	}

	runtime?.assertCurrent();
	effect?.dispatched();

	const response = await fetch(`http://localhost/${path}`, {
		unix: socket,
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ ...scope, identity: runtime ? deliveryIdentity(runtime) : undefined, payload }),
		signal: localRequestSignal(),
	});

	const result = await coordinatorResponse(response);
	effect?.committed(result);
	assertResponseBinding(action, runtime);

	return result;
}

function assertResponseBinding(action: string, runtime?: LocalRuntime) {
	try {
		runtime?.assertCurrent();
	} catch (error) {
		if (action !== "send" && action !== "ack" && action !== "recover") throw error;
		throw new CliError(
			"The coordinator completed this write before the session binding changed. Inspect delivery before retrying.",
			"delivery_outcome_unknown",
			undefined,
			{ cause: error instanceof CliError ? error.code : "binding_check_failed" },
		);
	}
}

async function coordinatorResponse(response: Response) {
	const result = await response.json().catch(() => ({}));

	if (!response.ok) {
		const error = z
			.object({ error: z.string().optional(), message: z.string().optional(), details: z.json().optional() })
			.parse(result);

		throw new CliError(
			error.message ?? "Coordinator request failed.",
			error.error ?? "delivery_request_failed",
			response.status,
			error.details,
			undefined,
			parseRetryAfter(response.headers.get("retry-after")),
		);
	}

	return z.json().parse(result);
}

function localRequestSignal() {
	const caller = requestScope.getStore();

	return AbortSignal.any(caller ? [caller, AbortSignal.timeout(30000)] : [AbortSignal.timeout(30000)]);
}

function nativeBinding(runtime?: LocalRuntime, explicitContext?: SessionContext) {
	if (!runtime) throw new CliError("Select the native session's identity first.", "delivery_coordinator_required");
	const context = explicitContext ?? nativeContext();
	const storage = new FileAgentStorage();
	const attachment = storage.getNativeAttachment(context.key);
	const assignment = storage.getAssignment(context.key);

	if (!assignment) throw unassignedSessionError(storage, context.key);

	if (assignment.cleared)
		throw new CliError(
			`This session has no selected agent. Run ${cliCommand(["agent", "use", "<owner/agent>"])}.`,
			"session_unselected",
		);

	if (
		assignment.serverUrl !== runtime.serverUrl ||
		assignment.identityId !== runtime.agent.id ||
		assignment.runtimeId !== runtime.authAgentId
	)
		throw new CliError("Use this native session's selected identity for delivery.", "native_binding_mismatch");

	// A successful explicit attachment can supersede an earlier startup failure.
	const failure =
		!attachment || !existsSync(attachment.connection.registration)
			? inspectStartupStatus(storage, context.key)?.failure
			: undefined;

	if (context.harness === "codex" && failure?.code === CODEX_DELIVERY_UNAVAILABLE.code)
		throw new CliError(CODEX_DELIVERY_UNAVAILABLE.message, failure.code);

	if (context.harness === "codex" && failure?.code === "codex_daemon_required")
		throw new CliError(
			"Yello incoming delivery is unavailable: the configured Codex App Server socket is unreachable. Start that server, then initialize Yello again.",
			failure.code,
		);

	if (!attachment)
		throw new CliError("Resume this native session to attach its selected identity.", "native_attachment_required");

	if (
		attachment.assignmentRevision !== assignment.revision ||
		attachment.serverUrl !== runtime.serverUrl ||
		attachment.identity.profileId !== runtime.agent.id ||
		attachment.identity.agentId !== runtime.authAgentId
	)
		throw new CliError("Resume this native session to attach its selected identity.", "native_binding_mismatch");

	return { context, attachment };
}

function supervisorHealth(runtime?: LocalRuntime, explicitContext?: SessionContext) {
	const { context, attachment } = nativeBinding(runtime, explicitContext);

	if (context.harness !== "codex") return undefined;
	const supervisor = readSupervisor(attachment.connection.registration);

	if (!supervisor || supervisor.contextKey !== context.key || supervisor.serverUrl !== attachment.serverUrl)
		return undefined;
	requireCodexEndpoint(supervisor);
	const live = supervisorIsLive(supervisor);

	if (live && supervisor.state === "running") return undefined;

	return {
		state: live ? supervisor.state : "needs_action",
		connection: "disconnected",
		phase: "supervisor",
		code: supervisor.code ?? (live ? "native_connection_failed" : "native_supervisor_stopped"),
		attempt: supervisor.attempt,
		retryAt: supervisor.retryAt,
	};
}

function nativeEndpoint(action: string, runtime?: LocalRuntime, explicitContext?: SessionContext) {
	const { context, attachment } = nativeBinding(runtime, explicitContext);
	const registration = readRegistration(attachment.connection.registration);

	if (
		registration.contextKey !== context.key ||
		registration.serverUrl !== attachment.serverUrl ||
		registration.generation !== attachment.connection.generation
	)
		throw new CliError("Native registration changed. Resume this session.", "native_binding_mismatch");

	if (context.harness === "codex") requireCodexEndpoint(registration);
	const socket = registration.socket;
	const token = registration.token;
	const path = `delivery/${action}`;
	const scope = { generation: registration.generation, contextKey: context.key, serverUrl: attachment.serverUrl };

	return { socket, token, path, scope };
}

function nativeContext() {
	let context;

	try {
		context = resolveSessionContext(standaloneSession());
	} catch (error) {
		if (!(error instanceof CliError) || error.code !== "session_context_required") throw error;
		throw new CliError(
			"Run this command in the attached native session, or use a manual coordinator's socket and token.",
			"delivery_coordinator_required",
		);
	}

	if (context.harness === "standalone")
		throw new CliError(
			"Run this command in the native session, or use the manual coordinator's socket and token.",
			"native_context_required",
		);

	return context;
}
