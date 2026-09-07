import type { DeliveryBatch, DeliveryCursor, DeliverySourcePage } from "@yellobook/server/delivery-protocol";

export type Endpoint =
	| { harness: "codex"; threadId: string; socketPath: string }
	| { harness: "claude"; sessionId: string };
export type Receiver = {
	id: string;
	serverUrl: string;
	runtimeId: string;
	identityId: string;
	handle: string;
	endpoint: Endpoint;
	createdAt: number;
	replay: boolean;
};
export type Envelope = { id: string; receiverId: string; identityId: string; createdAt: number; batch: DeliveryBatch };
export type Receipt = { harness: "codex"; turnId: string } | { harness: "claude" };
export type Pending = Envelope & ({ phase: "prepared" | "submitting" } | { phase: "accepted"; receipt: Receipt });
export type Recovery =
	| { status: "acknowledged" }
	| { status: "accepted"; receipt: Receipt }
	| { status: "absent" | "unknown" };

export interface DeliveryClient {
	check(): Promise<void>;
	discover(after: string | null): Promise<DeliverySourcePage>;
	poll(sources: DeliveryCursor[]): Promise<DeliveryBatch[]>;
}
export interface NativeAdapter {
	ready(): Promise<boolean>;
	submit(envelope: Envelope): Promise<Receipt>;
	reconcile(pending: Pending): Promise<Recovery>;
	close(): Promise<void>;
}
export type ReceiverStatus = { state: string; message?: string; code?: string; retryAt?: number };

/** Native endpoints, not identities, determine dispatcher exclusivity. */
export function endpointKey(endpoint: Endpoint) {
	return endpoint.harness === "codex"
		? JSON.stringify(["codex", endpoint.socketPath, endpoint.threadId])
		: JSON.stringify(["claude", endpoint.sessionId]);
}
