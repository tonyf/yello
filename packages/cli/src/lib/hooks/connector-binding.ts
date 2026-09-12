import { z } from "zod";
import type { FileAgentStorage, StartupRecord } from "@/lib/agent-storage";
import { CliError } from "@/lib/json-output";
import { NativeAttachment } from "./attachment";
import type { BindingObservation } from "./binding-observation";
import type { ConnectorDelivery } from "./connector-delivery";
import { matchesRegistration, type NativeRegistration } from "./registration";

const ConnectorBody = z.object({
	generation: z.string().optional(),
	contextKey: z.string().optional(),
	serverUrl: z.string().optional(),
	payload: z.json().optional(),
	identity: z.json().optional(),
});

export type ConnectorBody = z.infer<typeof ConnectorBody>;

const StartupBinding = z.object({
	kind: z.never().optional(),
	version: z.literal(1),
	contextKey: z.string(),
	serverUrl: z.string(),
	attemptId: z.string(),
	phase: z.enum(["reserved", "provisioned", "selected"]),
	expectedRevision: z.string().nullable(),
	identity: NativeAttachment.shape.identity.extend({ profileId: z.string().optional() }).optional(),
	assignmentRevision: z.string().optional(),
	connection: NativeAttachment.shape.connection.optional(),
});

export class ConnectorBinding {
	private binding?: StartupRecord | NativeAttachment;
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
		let saved: StartupRecord | NativeAttachment | null | undefined;

		try {
			saved = this.readRecord(this.binding);
		} catch (error) {
			return { kind: "invalid", error };
		}

		if (
			saved?.assignmentRevision === this.binding.assignmentRevision &&
			(saved?.connection?.generation !== this.registration.generation ||
				saved?.connection?.registration !== this.path)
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
	assertCurrent() {
		if (!this.binding) return;
		this.assertRecord(this.binding, this.readRecord(this.binding));
	}
	bind(candidate: StartupRecord | NativeAttachment | undefined) {
		if (
			!candidate ||
			candidate.contextKey !== this.registration.contextKey ||
			candidate.serverUrl !== this.registration.serverUrl
		)
			throw new CliError("Native connector binding does not match.", "native_binding_mismatch");

		if (this.binding && this.binding.assignmentRevision !== candidate.assignmentRevision)
			throw new CliError("Native connector cannot replace its identity.", "native_binding_mismatch");
		this.assertRecord(candidate, this.readRecord(candidate));
		this.binding = candidate;
	}
	private readRecord(record: StartupRecord | NativeAttachment) {
		return "kind" in record
			? this.storage.getNativeAttachment(record.contextKey)
			: this.storage.getStartup(record.contextKey);
	}
	private assertRecord(
		record: StartupRecord | NativeAttachment,
		saved: StartupRecord | NativeAttachment | null | undefined,
	) {
		if (!record.identity || !record.assignmentRevision)
			throw new CliError("No selected startup identity.", "native_binding_mismatch");

		if (
			saved?.identity?.agentId !== record.identity.agentId ||
			saved?.identity?.profileId !== record.identity.profileId ||
			saved?.identity?.serverUrl !== record.identity.serverUrl ||
			saved?.identity?.assignmentRevision !== record.identity.assignmentRevision ||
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
	native: {
		closed(): boolean;
		initialized(): Promise<boolean>;
		channelEnabled: boolean;
		stop(): void;
		refresh?(): void;
		bound?(record: StartupRecord | NativeAttachment): void;
		request?: ConnectorDelivery["request"];
		deliveryState?: ConnectorDelivery["state"];
	},
) {
	return async (request: Request) => {
		try {
			native.refresh?.();

			if (!authorized(request, registration, native.closed())) return new Response(null, { status: 403 });

			const body = ConnectorBody.parse(await request.json());

			if (!matchesRegistration(body, registration)) return new Response(null, { status: 409 });
			const action = new URL(request.url).pathname;

			if (action === "/close") {
				native.stop();

				return new Response(null, { status: 204 });
			}

			if (action === "/bind" && native.channelEnabled) {
				const candidate = z.union([NativeAttachment, StartupBinding]).safeParse(body.payload);

				if (!candidate.success)
					throw new CliError("Native connector binding does not match.", "native_binding_mismatch");
				binding.bind(candidate.data);
				native.bound?.(candidate.data);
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
				channelEnabled: native.channelEnabled,
				delivery: native.deliveryState?.(),
			});
		} catch (error) {
			return connectorError(error);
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

function connectorError(cause: unknown) {
	if (cause instanceof CliError)
		return Response.json(
			{ error: cause.code, message: cause.message, details: cause.details },
			{ status: cause.status ?? 409 },
		);

	return Response.json({ error: "native_request_failed", message: "Native request failed." }, { status: 409 });
}
