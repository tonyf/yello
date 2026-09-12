import { z } from "zod";
import { FileAgentStorage } from "@/lib/agent-storage";
import { readRegistration } from "@/lib/hooks/registration";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";
import { resolveSessionContext, standaloneSession } from "@/lib/session-context";
import { deliveryIdentity } from "./identity";

export async function localDeliveryRequest<T>(action: string, payload: T, runtime?: AgentRuntime) {
	runtime?.assertCurrent();

	const legacySocket = process.env.YELLO_DELIVERY_SOCKET,
		legacyToken = process.env.YELLO_DELIVERY_TOKEN;

	let socket: string,
		token: string,
		path = action;

	let scope: Partial<ReturnType<typeof nativeEndpoint>["scope"]> = {};

	if (legacySocket || legacyToken) {
		if (!legacySocket || !legacyToken)
			throw new CliError(
				"The manual coordinator socket and token are both required.",
				"delivery_coordinator_required",
			);
		socket = legacySocket;
		token = legacyToken;
	} else {
		({ socket, token, path, scope } = nativeEndpoint(action, runtime));
	}

	const response = await fetch(`http://localhost/${path}`, {
		unix: socket,
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ ...scope, identity: runtime ? deliveryIdentity(runtime) : undefined, payload }),
		signal: AbortSignal.timeout(30000),
	});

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
		);
	}

	return z.json().parse(result);
}

function nativeEndpoint(action: string, runtime?: AgentRuntime) {
	if (!runtime) throw new CliError("Select the native session's identity first.", "delivery_coordinator_required");
	const context = nativeContext();
	const storage = new FileAgentStorage();
	const attachment = storage.getNativeAttachment(context.key);
	const assignment = storage.getAssignment(context.key);

	if (
		!attachment ||
		!assignment ||
		assignment.cleared ||
		attachment.assignmentRevision !== assignment.revision ||
		attachment.serverUrl !== runtime.serverUrl ||
		attachment.identity.profileId !== runtime.agent.id ||
		attachment.identity.agentId !== runtime.authAgentId
	)
		throw new CliError("Resume this native session to attach its selected identity.", "native_binding_mismatch");
	const registrationPath = process.env.YELLO_NATIVE_REGISTRATION?.trim() || attachment.connection.registration;

	if (registrationPath !== attachment.connection.registration)
		throw new CliError(
			"The configured registration differs from this session's attachment.",
			"native_binding_mismatch",
		);
	const registration = readRegistration(registrationPath);

	if (registration.protocolVersion !== 2)
		throw new CliError("Restart the native connector with this CLI version.", "native_connector_upgrade_required");

	if (
		registration.contextKey !== context.key ||
		registration.serverUrl !== runtime.serverUrl ||
		registration.generation !== attachment.connection.generation
	)
		throw new CliError("Native registration changed. Resume this session.", "native_binding_mismatch");
	const socket = registration.socket;
	const token = registration.token;
	const path = `delivery/${action}`;
	const scope = { generation: registration.generation, contextKey: context.key, serverUrl: runtime.serverUrl };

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
