import type { FileAgentStorage, StartupRecord } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { matchesRegistration, type NativeRegistration } from "./registration";

export class ConnectorBinding {
	private binding?: StartupRecord;
	constructor(
		private readonly storage: FileAgentStorage,
		private readonly registration: NativeRegistration,
		private readonly path: string,
	) {}
	get selected() {
		return this.binding !== undefined;
	}
	assertCurrent() {
		if (!this.binding) return;
		this.assertRecord(this.binding);
	}
	bind(candidate: StartupRecord | undefined) {
		if (
			!candidate ||
			candidate.contextKey !== this.registration.contextKey ||
			candidate.serverUrl !== this.registration.serverUrl
		)
			throw new CliError("Native connector binding does not match.", "native_binding_mismatch");
		if (this.binding && this.binding.assignmentRevision !== candidate.assignmentRevision)
			throw new CliError("Native connector cannot replace its identity.", "native_binding_mismatch");
		this.assertRecord(candidate);
		this.binding = candidate;
	}
	private assertRecord(record: StartupRecord) {
		if (!record.identity || !record.assignmentRevision)
			throw new CliError("No selected startup identity.", "native_binding_mismatch");
		const saved = this.storage.getStartup(record.contextKey);
		if (
			JSON.stringify(saved?.identity) !== JSON.stringify(record.identity) ||
			saved?.assignmentRevision !== record.assignmentRevision ||
			saved?.connection?.generation !== this.registration.generation ||
			saved?.connection?.registration !== this.path
		)
			throw new CliError("Startup binding changed.", "native_binding_mismatch");
		this.storage.assertSelectionCurrent(
			{ kind: "agent-session", key: `identity:${record.identity.handle}`, source: "hook" },
			record.serverUrl,
			record.identity,
			{ key: record.contextKey, revision: record.assignmentRevision },
		);
	}
}
export function connectorHandler(
	registration: NativeRegistration,
	binding: ConnectorBinding,
	native: { closed(): boolean; initialized(): Promise<boolean>; channelEnabled: boolean; stop(): void },
) {
	return async (request: Request) => {
		if (!authorized(request, registration, native.closed())) return new Response(null, { status: 403 });
		try {
			const body = (await request.json()) as {
				generation?: string;
				contextKey?: string;
				serverUrl?: string;
				payload?: StartupRecord;
			};
			if (!matchesRegistration(body, registration)) return new Response(null, { status: 409 });
			const action = new URL(request.url).pathname;
			if (action === "/close") {
				native.stop();
				return new Response(null, { status: 204 });
			}
			if (action === "/bind" && native.channelEnabled) binding.bind(body.payload);
			else if (action !== "/status") return new Response(null, { status: 409 });
			binding.assertCurrent();
			const initialized = await native.initialized();
			if (native.closed()) return new Response(null, { status: 409 });
			return Response.json({
				generation: registration.generation,
				contextKey: registration.contextKey,
				serverUrl: registration.serverUrl,
				state: connectionState(binding.selected, initialized),
				channelEnabled: native.channelEnabled,
			});
		} catch {
			return new Response(null, { status: 409 });
		}
	};
}

function connectionState(selected: boolean, initialized: boolean) {
	if (!selected) return "unbound";
	return initialized ? "ready" : "pending";
}

function authorized(request: Request, registration: NativeRegistration, closed: boolean) {
	return (
		!closed && request.method === "POST" && request.headers.get("authorization") === `Bearer ${registration.token}`
	);
}
