import type { SessionContext } from "./session-context";

export type ReceivePreference = "auto" | "paused" | "manual";
export type SessionAssignment = {
	context: SessionContext;
	serverUrl: string;
	identityId: string;
	runtimeId: string;
	handle: string;
	revision: string;
	preference: ReceivePreference;
	state: "active" | "switching" | "needs_attention";
	receiverId: string | null;
	createdAt: number;
	updatedAt: number;
};

export type AssignmentReference = { contextKey: string; revision: string };
