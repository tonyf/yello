import type { AssignmentRow, ReceiverView } from "./delivery/types";

export type Harness = "codex" | "claude";
export type SessionContext =
	| { key: string; harness: Harness; sessionId: string }
	| { key: string; harness: "standalone"; source: "flag" | "environment" };
export type HookInput = { hook_event_name?: unknown; session_id?: unknown; agent_id?: unknown };
export type HarnessInstance = { pid: number; processStart: string };
export type SessionView = {
	context: SessionContext;
	assignment:
		| (Pick<AssignmentRow, "handle" | "revision" | "preference" | "state"> & {
				serverUrl: string;
				identityId: string;
		  })
		| null;
	receiver?: ReceiverView;
	resumeCommand?: string;
	warnings: string[];
};
