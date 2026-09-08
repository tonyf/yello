import type { SessionContext } from "./session-context";

export type ReceivePreference = "auto" | "paused" | "manual";

/** Which authorized identity a native context has selected, and whether it receives automatically. */
export type SessionAssignment = {
	context: SessionContext;
	serverUrl: string;
	identityId: string;
	runtimeId: string;
	handle: string;
	/** Changes only when the identity or runtime changes; every event and receiver carries it. */
	revision: string;
	preference: ReceivePreference;
	state: "active" | "switching";
	receiverId: string | null;
	createdAt: number;
	updatedAt: number;
};

export type AssignmentReference = { contextKey: string; revision: string };
