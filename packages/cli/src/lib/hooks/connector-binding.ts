import { z } from "zod";
import type { FileAgentStorage } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { NativeAttachment } from "./attachment";
import type { BindingObservation } from "./binding-observation";
import type { ConnectorDelivery } from "./connector-delivery";
import type { NativeRegistration } from "./registration";

const ConnectorBody = z.object({
	generation: z.string().optional(),
	contextKey: z.string().nullable().optional(),
	serverUrl: z.string().optional(),
	payload: z.json().optional(),
	identity: z.json().optional(),
	sessionEnd: z.boolean().optional(),
});

export type ConnectorBody = z.infer<typeof ConnectorBody>;

export class ConnectorBinding {
	private binding?: NativeAttachment;
	clear() {
		this.binding = undefined;
	}
	constructor(
		private readonly storage: FileAgentStorage,
		private readonly registration: NativeRegistration,
		private readonly path: string,
	) {}
	observe(): BindingObservation {
		if (!this.binding) return { kind: "current" };
		let saved: NativeAttachment | null | undefined;

		try {
			saved = this.storage.getNativeAttachment(this.binding.contextKey);
		} catch (error) {
			return { kind: "invalid", error };
		}

		if (
			saved?.assignmentRevision === this.binding.assignmentRevision &&
			(saved?.connection.generation !== this.registration.generation || saved?.connection.registration !== this.path)
		)
			return { kind: "replaced" };

		try {
			this.assertRecord(this.binding, saved);

			return { kind: "current" };
		} catch (error) {
			return { kind: "changed", error };
		}
	}
	get selected() {
		return this.binding !== undefined;
	}
	get contextKey() {
		return this.binding?.contextKey;
	}
	assertCurrent() {
		if (!this.binding) return;
		this.assertRecord(this.binding, this.storage.getNativeAttachment(this.binding.contextKey));
	}
	bind(candidate: NativeAttachment | undefined) {
		if (
			!candidate ||
			candidate.contextKey !== this.registration.contextKey ||
			candidate.serverUrl !== this.registration.serverUrl
		)
			throw new CliError("Native connector binding does not match.", "native_binding_mismatch");

		if (this.binding && this.binding.assignmentRevision !== candidate.assignmentRevision)
			throw new CliError("Native connector cannot replace its identity.", "native_binding_mismatch");
		this.assertRecord(candidate, this.storage.getNativeAttachment(candidate.contextKey));
		this.binding = candidate;
	}
	/** Validate the proposed identity and endpoint before reserving a native context. */
	assertCandidate(record: NativeAttachment) {
		if (
			!record.contextKey.startsWith(`${this.registration.via}:`) ||
			record.serverUrl !== this.registration.serverUrl ||
			record.connection.registration !== this.path ||
			record.connection.generation !== this.registration.generation ||
			(this.binding?.contextKey === record.contextKey &&
				this.binding.assignmentRevision !== record.assignmentRevision)
		)
			throw new CliError("Native connector binding does not match.", "native_binding_mismatch");
		this.storage.assertSelectionCurrent(
			{ kind: "agent-session", key: `identity:${record.identity.handle}`, source: "hook" },
			record.serverUrl,
			record.identity,
			{ key: record.contextKey, revision: record.assignmentRevision },
		);
	}
	/** Only the connector holding the context lease may replace the saved attachment. */
	publish(record: NativeAttachment) {
		this.assertCandidate(record);
		this.storage.setNativeAttachment(record);
		this.bind(record);
	}

	private assertRecord(record: NativeAttachment, saved: NativeAttachment | null | undefined) {
		if (
			saved?.identity.agentId !== record.identity.agentId ||
			saved?.identity.profileId !== record.identity.profileId ||
			saved?.identity.serverUrl !== record.identity.serverUrl ||
			saved?.identity.assignmentRevision !== record.identity.assignmentRevision ||
			saved?.assignmentRevision !== record.assignmentRevision ||
			saved?.connection.generation !== this.registration.generation ||
			saved?.connection.registration !== this.path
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
	native: {
		closed(): boolean;
		initialized(): Promise<boolean>;
		stop(): void;
		/** Codex schedules its close; a Claude channel releases only the ended session. */
		sessionEnd?(): void | Promise<void>;
		refresh?(): void;
		/** The connector owns context transitions; the binding only validates the record it is handed. */
		bind(record: NativeAttachment | undefined): void;
		request?: ConnectorDelivery["request"];
		deliveryState?: ConnectorDelivery["state"];
		stream?(): { active: boolean; generation?: string; since?: string } | undefined;
	},
) {
	return async (request: Request) => {
		try {
			native.refresh?.();

			if (!authorized(request, registration, native.closed())) return new Response(null, { status: 403 });

			const body = ConnectorBody.parse(await request.json());

			const action = new URL(request.url).pathname;

			if (!admitted(action, body, registration)) return new Response(null, { status: 409 });

			if (action === "/close") {
				if (body.sessionEnd === true && native.sessionEnd) await native.sessionEnd();
				else native.stop();

				return new Response(null, { status: 204 });
			}

			if (action === "/bind") {
				const candidate = NativeAttachment.safeParse(body.payload);

				if (!candidate.success)
					throw new CliError("Native connector binding does not match.", "native_binding_mismatch");
				native.bind(candidate.data);
			} else if (action.startsWith("/delivery/") && native.request) {
				binding.assertCurrent();

				return Response.json(await native.request(action.slice(10), body.payload, body.identity, request.signal));
			} else if (action !== "/status") return new Response(null, { status: 409 });
			binding.assertCurrent();
			const initialized = await native.initialized();

			if (native.closed()) return new Response(null, { status: 409 });

			return Response.json({
				generation: registration.generation,
				contextKey: registration.contextKey,
				serverUrl: registration.serverUrl,
				state: connectionState(binding.selected, initialized),
				delivery: native.deliveryState?.(),
				stream: native.stream?.(),
			});
		} catch (error) {
			return connectorError(error);
		}
	};
}

/** A bind names the context it wants; every other action must name the bound context. */
function admitted(action: string, body: ConnectorBody, registration: NativeRegistration) {
	if (body.generation !== registration.generation || body.serverUrl !== registration.serverUrl) return false;

	if (action === "/bind") {
		const candidate = NativeAttachment.safeParse(body.payload);

		if (!candidate.success) throw new CliError("Native connector binding does not match.", "native_binding_mismatch");

		return body.contextKey != null && candidate.data.contextKey === body.contextKey;
	}

	if (action === "/status" && registration.contextKey === null) return true;

	return body.contextKey === registration.contextKey;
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

function connectorError(cause: unknown) {
	if (cause instanceof CliError)
		return Response.json(
			{ error: cause.code, message: cause.message, details: cause.details },
			{ status: cause.status ?? 409 },
		);

	return Response.json({ error: "native_request_failed", message: "Native request failed." }, { status: 409 });
}
