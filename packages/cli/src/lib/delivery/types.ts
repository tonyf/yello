import type { DeliveryBatch, DeliveryCursor } from "@yellobook/server/delivery-protocol";
import type { z } from "zod";
import type * as schemas from "./schemas";
export type Endpoint = z.infer<typeof schemas.Endpoint>;
export type Offer = z.infer<typeof schemas.Offer>;
export type Failure = z.infer<typeof schemas.Failure>;
export type Transition = z.infer<typeof schemas.Transition>;
export type Preference = Transition["target"]["preference"];
export type LockRole = "worker" | "channel" | "maintenance" | "hook";
export type ProcessOutcome = "alive" | "dead" | "unknown";
export type ReceiverState =
	| "pending"
	| "offline"
	| "needs_attention"
	| "awaiting_receipt"
	| "ready"
	| "connecting"
	| "turn_boundary"
	| "needs_setup";
export type ReceiverStatus = {
	state: ReceiverState;
	code?: string;
	message?: string;
	lastFailure?: Failure;
	reofferDue?: boolean;
	pending?: { transitionId: string; ageMs: number };
};
export type AssignmentRow = {
	context_key: string;
	server_url: string;
	revision: string;
	identity_id: string;
	runtime_id: string;
	handle: string;
	preference: Preference;
	receiver_id: string | null;
	updated_at: number;
} & ({ state: "active"; transition: null } | { state: "transitioning"; transition: Transition });
export type BindingRow = {
	pid: number;
	process_start: string;
	context_key: string;
	binding_revision: number;
	registered_by_start: string;
	registered_at: number;
};
export type ReceiverRow = {
	id: string;
	server_url: string;
	identity_id: string;
	context_key: string;
	runtime_id: string;
	handle: string;
	assignment_revision: string;
	endpoint: Endpoint;
	endpoint_key: string;
	endpoint_epoch: number;
	enabled: 0 | 1;
	baseline_at: number | null;
	start_mode: "tail" | "replay";
	route_revision: number;
	next_seq: number;
	scan_at: number | null;
	failure: Failure | null;
	push_stopped_epoch: number | null;
	push_unsupported: 0 | 1;
	created_at: number;
};
export type SourceRow = { receiver_id: string; chat_id: string; generation: string; position: string };
export type InboxRow = {
	receiver_id: string;
	id: string;
	seq: number;
	chat_id: string;
	generation: string;
	start: string;
	end: string;
	digest: string;
	batch: DeliveryBatch;
	offers: number;
	created_at: number;
} & ({ phase: "queued"; offer: null } | { phase: "offered"; offer: Offer });
export type ReceiptRow = {
	receiver_id: string;
	batch_id: string;
	chat_id: string;
	generation: string;
	start: string;
	end: string;
	digest: string;
	at: number;
	via: "ack" | "resolve";
};
export type ConnectionRow = {
	receiver_id: string;
	generation: string;
	owner: string;
	endpoint_epoch: number;
	assignment_revision: string;
	binding_revision: number | null;
	path: "codex" | "claude";
	active: 0 | 1;
	connected_at: number;
	probe_offers: number;
	probe: Offer | null;
	verified_at: number | null;
};
export type ContinuationRow = {
	context_key: string;
	chain_id: string;
	blocks: number;
	last_receiver_id: string;
	last_batch_id: string;
	updated_at: number;
};
export type EndpointLockRow = {
	endpoint_key: string;
	receiver_id: string;
	role: LockRole;
	owner: string;
	pid: number;
	process_start: string;
	acquired_at: number;
};
export type ReplyLockRow = {
	receiver_id: string;
	batch_id: string;
	owner: string;
	pid: number;
	process_start: string;
	acquired_at: number;
};
export type RouteRow = { server_url: string; identity_id: string; chat_id: string; receiver_id: string };
export type Fences = {
	assignmentRevision: string;
	endpointEpoch: number;
	routeRevision: number;
	owner?: string;
	bindingRevision?: number;
	binding?: { pid: number; processStart: string };
	connectionGeneration?: string;
};
export type BindingFences = Required<Pick<Fences, "binding" | "bindingRevision">>;
export type ActionFences = Fences | BindingFences;
export type Attempt = Fences & {
	attemptId: string;
	owner: string;
	requested: DeliveryCursor[];
	staged: Map<string, DeliveryCursor>;
};
export type Selector = {
	contextKey: string;
	receiverId: string;
	batchId: string;
	revision: string;
	connectionGeneration?: string;
};
export type Reservation = {
	receiverId: string;
	batchId: string;
	offer: Offer;
	fences: Fences;
	previous: Pick<InboxRow, "phase" | "offers" | "offer">;
};
export type ProbeReservation = {
	receiverId: string;
	offer: Offer;
	fences: Fences;
	previous: { probe: Offer | null; probe_offers: number };
};
export type Settlement = { kind: "success"; turnId?: string } | { kind: "uncertain" } | { kind: "rejected" };
export type ReceiverView = {
	id: string;
	context: string;
	serverUrl: string;
	handle: string;
	identityId: string;
	enabled: boolean;
	selected: boolean;
	preference: Preference | null;
	depth: number;
	head?: { batchId: string; phase: InboxRow["phase"]; offers: number; offeredAt?: number };
	lock?: { role: LockRole; pid: number; alive: ProcessOutcome };
	connection?: { path: ConnectionRow["path"]; generation: string; verified: boolean };
	hooks: { installed: boolean; configPath: string | null };
} & ReceiverStatus;
