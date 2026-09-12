import { FileAgentStorage } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { requireAgentRuntime, type AgentRuntime } from "@/lib/runtime";
import type { SessionContext } from "@/lib/session-context";
import type { NativeAttachment } from "./attachment";
import { connectionFor } from "./host-connection";
import { readRegistration, registrationRequest, verifyRegistration, type NativeRegistration } from "./registration";

/** Attach an already selected identity without provisioning another runtime. */
export async function attachSelectedSession(
	context: SessionContext,
	nativeSocket?: string,
	signal = AbortSignal.timeout(15000),
	options: { question?: "offer" | "defer"; connection?: Awaited<ReturnType<typeof connectionFor>> } = {},
) {
	if (context.harness === "standalone") return undefined;
	const storage = new FileAgentStorage();
	const runtime = await requireAgentRuntime({}, { kind: "agent-session", key: context.key, source: "hook" });

	try {
		runtime.assertCurrent();
		const assignment = storage.getAssignment(context.key);

		if (!assignment || assignment.cleared)
			throw new CliError("Select an identity for this session first.", "assignment_changed");
		const previous = storage.getNativeAttachment(context.key) ?? storage.getStartup(context.key);

		const connection =
			options.connection ??
			(await connectionFor(context, context.harness, runtime.serverUrl, previous, nativeSocket, signal));

		if (connection.registration.protocolVersion !== 2)
			throw new CliError("Restart the native connector with this CLI version.", "native_connector_upgrade_required");
		runtime.assertCurrent();

		const record: NativeAttachment = {
			version: 1,
			kind: "native-attachment",
			contextKey: context.key,
			serverUrl: runtime.serverUrl,
			identity: { ...runtime.validatedIdentity, profileId: runtime.agent.id },
			assignmentRevision: assignment.revision,
			connection: { registration: connection.path, generation: connection.registration.generation },
		};

		storage.setNativeAttachment(record);

		let preference = storage.initializeDeliveryPreference(
			{ contextKey: context.key, serverUrl: runtime.serverUrl, profileId: runtime.agent.id },
			runtime.agent.kind,
			assignment.revision,
		);

		const askDelivery = preference.selection.mode === "unconfigured" && !preference.questionOffered;
		const result = await bindSelection(storage, runtime, connection, record);
		runtime.assertCurrent();

		if (askDelivery && options.question !== "defer")
			preference = storage.updateDeliveryPreference(preference, assignment.revision, preference.revision, {
				selection: preference.selection,
				paused: preference.paused,
				questionOffered: true,
			});

		const attached = {
			state: result.state === "unbound" ? ("pending" as const) : result.state,
			handle: runtime.agent.handle,
			serverUrl: runtime.serverUrl,
			visibility: runtime.agent.visibility,
			askDelivery,
			delivery: {
				selection: preference.selection,
				paused: preference.paused,
				revision: preference.revision,
				assignmentRevision: assignment.revision,
			},
		};

		const output: typeof attached & { question?: string; choices?: string[]; instructions?: string } = attached;

		if (askDelivery) {
			output.question = "Receive messages from all current and future chats, specific peers, or not now?";
			output.choices = ["All chats", "Specific peers", "Not now"];
			output.instructions =
				"Use the host's native question tool. Apply the choice with delivery listen --all, --peer <handle-or-profile-id> (repeat for multiple peers), or --not-now, including the returned assignment and preference revision flags. If dismissed, leave incoming delivery unconfigured.";
		}

		return output;
	} finally {
		runtime.auth.destroy();
	}
}

async function bindSelection(
	storage: FileAgentStorage,
	runtime: AgentRuntime,
	connection: { path: string; registration: NativeRegistration },
	record: NativeAttachment,
) {
	try {
		return await registrationRequest(connection.registration, "bind", record);
	} catch (error) {
		if (!(error instanceof CliError) || error.code !== "native_binding_rejected") throw error;
		runtime.assertCurrent();
		const refreshed = readRegistration(connection.path);

		if (refreshed.generation === connection.registration.generation) throw error;

		if (
			refreshed.protocolVersion !== 2 ||
			refreshed.via !== connection.registration.via ||
			refreshed.socket !== connection.registration.socket ||
			refreshed.nativeSocket !== connection.registration.nativeSocket
		)
			throw new CliError("The native connector changed during selection.", "native_binding_mismatch");
		await verifyRegistration(refreshed, record.contextKey, runtime.serverUrl);
		runtime.assertCurrent();
		record.connection.generation = refreshed.generation;
		storage.setNativeAttachment(record);

		// Identity replacement rotates authority while rejecting the first bind. Retry once
		// with the verified authority, keeping the same assignment and native endpoint.
		return registrationRequest(refreshed, "bind", record);
	}
}
