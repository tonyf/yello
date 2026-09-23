import { z } from "zod";
import { FileAgentStorage } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { requireAgentHandle, type AgentRuntime } from "@/lib/runtime";
import { resolveSessionContext, standaloneSession, type SessionContext } from "@/lib/session-context";
import { localDeliveryRequest } from "./client";
import type { DeliveryPreference } from "./subscription";

export type PreferenceCommand = {
	all?: boolean;
	peer?: string[];
	"not-now"?: boolean;
	"assignment-revision"?: string;
	"preference-revision"?: string;
	cursor?: string;
};

export async function configureDelivery(
	runtime: AgentRuntime,
	action: "listen" | "pause" | "resume",
	input: PreferenceCommand,
	context?: SessionContext,
	onSaved?: (preference: DeliveryPreference) => void,
) {
	const { storage, assignment, target, preference } = preferenceFor(runtime, context);
	const modes = Number(!!input.all) + Number(!!input.peer?.length) + Number(!!input["not-now"]);

	if (modes > 1) throw new CliError("Choose --all, --peer, or --not-now.", "invalid_arguments");

	if (action === "listen" && !modes) return selectionQuestion(runtime, preference, assignment.revision, input.cursor);

	if (action === "resume" && preference.selection.mode === "unconfigured")
		throw new CliError(
			"Choose all chats or specific peers with delivery listen first.",
			"delivery_selection_required",
		);
	const selection = await selectedPeers(runtime, preference, input);
	const paused = action === "pause" || !!input["not-now"];
	runtime.assertCurrent();

	const saved: DeliveryPreference = storage.updateDeliveryPreference(
		target,
		input["assignment-revision"] ?? assignment.revision,
		input["preference-revision"] ?? preference.revision,
		{ selection, paused, questionOffered: true },
	);

	onSaved?.(saved);

	const connection = await localDeliveryRequest("refresh", {}, runtime, context).catch((error) => ({
		state: "needs_action",
		code: error instanceof CliError ? error.code : "native_connection_failed",
	}));

	return { preference: saved, connection };
}

function preferenceFor(runtime: AgentRuntime, explicitContext?: SessionContext) {
	const context = explicitContext ?? resolveSessionContext(standaloneSession());

	if (context.harness === "standalone")
		throw new CliError("Configure delivery from the native session.", "native_context_required");
	const storage = new FileAgentStorage();
	const assignment = storage.getAssignment(context.key);

	if (
		!assignment ||
		assignment.cleared ||
		assignment.serverUrl !== runtime.serverUrl ||
		assignment.identityId !== runtime.agent.id ||
		assignment.runtimeId !== runtime.authAgentId
	)
		throw new CliError("The native session uses another identity.", "delivery_identity_mismatch");
	const target = { contextKey: context.key, serverUrl: runtime.serverUrl, profileId: runtime.agent.id };
	const preference = storage.initializeDeliveryPreference(target, runtime.agent.kind, assignment.revision);

	return { storage, assignment, target, preference };
}

async function selectionQuestion(
	runtime: AgentRuntime,
	preference: DeliveryPreference,
	assignmentRevision: string,
	cursor?: string,
) {
	const page = await runtime.api.discoveryPage(cursor);
	const peers = new Map<string, { id: string; name: string; handle: string | null }>();

	for (const chat of page.data)
		for (const peer of chat.participants) if (peer.id !== runtime.agent.id) peers.set(peer.id, peer);

	return {
		preference,
		assignmentRevision,
		question: "Receive messages from all current and future chats, specific peers, or not now?",
		choices: ["All chats", "Specific peers", "Not now"],
		peers: [...peers.values()],
		nextCursor: page.cursor,
	};
}

async function selectedPeers(runtime: AgentRuntime, preference: DeliveryPreference, input: PreferenceCommand) {
	let selection = preference.selection;

	if (input.all) selection = { mode: "all" };

	if (input.peer?.length) {
		const ids: string[] = [];

		for (const value of input.peer) {
			if (z.uuid().safeParse(value).success) {
				ids.push(value);
				continue;
			}

			const handle = requireAgentHandle(value);
			const profile = await runtime.api.profile(`${handle.owner}/${handle.username}`);

			if (!("agent" in profile)) throw new CliError("Agent profile not found.", "agent_not_found");
			ids.push(profile.agent.agentId);
		}

		const unique = [...new Set(ids)];
		await validatePeers(runtime, unique);
		selection = { mode: "peers", peerProfileIds: unique };
	}

	return selection;
}

async function validatePeers(runtime: AgentRuntime, unique: string[]) {
	for (let offset = 0; offset < unique.length; offset += 500) {
		const page = unique.slice(offset, offset + 500);
		const resolved = await runtime.api.discoveryPeers(page);
		const returned = new Set(resolved.data.map((peer) => peer.id));

		if (returned.size !== page.length || page.some((id) => !returned.has(id)))
			throw new CliError("One or more peers are unavailable.", "delivery_peer_unavailable");
	}
}
