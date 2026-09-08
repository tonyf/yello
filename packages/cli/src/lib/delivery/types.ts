import type { DeliveryBatch, DeliveryStreamEvent, DeliveryStreamRequest } from "@yellobook/server/delivery-protocol";
import type { AssignmentReference } from "@/lib/session-types";

export type Endpoint =
	| { harness: "codex"; threadId: string; socketPath: string }
	| { harness: "claude"; sessionId: string };

/** One durable journal: checkpoints, queue, and receipts for one identity in one native context. */
export type Receiver = {
	id: string;
	serverUrl: string;
	runtimeId: string;
	identityId: string;
	handle: string;
	endpoint: Endpoint;
	createdAt: number;
	replay: boolean;
	assignment: AssignmentReference;
};

export type Envelope = {
	kind: "messages";
	id: string;
	receiverId: string;
	identityId: string;
	createdAt: number;
	batch: DeliveryBatch;
	assignmentRevision: string;
};
export type Probe = {
	kind: "probe";
	id: string;
	receiverId: string;
	identityId: string;
	createdAt: number;
	assignmentRevision: string;
	connectionGeneration: string;
};
export type NativeEvent = Envelope | Probe;

/** How a batch was last presented to the native session. Turn-boundary hooks are always available. */
export type OfferPath = "codex" | "claude" | "hook";
export type Offer = { via: OfferPath; at: number; turnId?: string; event?: string; uncertain?: boolean };

/**
 * Queue phases. `queued` has not been shown to the native session since it was created or requeued.
 * `offered` was presented at least once and awaits explicit acknowledgement; repeats are redelivery.
 */
export type Queued = NativeEvent & { offers: number } & (
		| { phase: "queued" }
		| { phase: "offered"; offer: Offer; offeredAt: number }
	);

export type ConnectionState = { generation: string; connectedAt: number; verifiedAt?: number; active: boolean };
export type ReceiverStatus = { state: string; message?: string; code?: string; retryAt?: number };

export interface DeliveryClient {
	/** One authenticated handshake. Used when a native connection is (re)established, never as a keepalive. */
	check(): Promise<void>;
	subscribe(request: DeliveryStreamRequest): AsyncGenerator<DeliveryStreamEvent>;
	close(): void;
}

/** A push path into the native session. Adapters never touch the journal. */
export interface NativeAdapter {
	readonly connectionGeneration?: string;
	ready(maxAgeMs?: number): Promise<boolean>;
	/** Resolves once the session has the event, or throws a classified DeliveryFailure. */
	submit(event: NativeEvent): Promise<Offer>;
	/** Native evidence, from notifications already received, that an offer will never be read. */
	failed(offer: Offer): boolean;
	close(): Promise<void>;
}

/** Native endpoints, not identities, determine worker exclusivity. */
export function endpointKey(endpoint: Endpoint) {
	return endpoint.harness === "codex"
		? JSON.stringify(["codex", endpoint.socketPath, endpoint.threadId])
		: JSON.stringify(["claude", endpoint.sessionId]);
}
