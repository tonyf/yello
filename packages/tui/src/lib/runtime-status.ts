export type RuntimeStatus = "starting" | "running" | "stopped" | "error";

export type RuntimeStatusState = {
	status: RuntimeStatus;
	instanceId?: string;
	error?: string;
};

export type RuntimeStatusEvent =
	| { type: "launch-rejected"; error: string }
	| { type: "launch"; instanceId: string }
	| { type: "spawned"; instanceId: string }
	| { type: "exited"; code: number | null; instanceId?: string }
	| { type: "spawn-error"; error: string; instanceId?: string }
	| { type: "stop"; instanceId?: string };

/** Launcher runtime status state machine: maps lifecycle events to the next status state. */
export function transitionRuntimeStatus(event: RuntimeStatusEvent): RuntimeStatusState {
	switch (event.type) {
		case "launch-rejected":
			return { status: "error", error: event.error };
		case "launch":
			return { status: "starting", instanceId: event.instanceId };
		case "spawned":
			return { status: "running", instanceId: event.instanceId };
		case "exited":
			return event.code === 0 || event.code === null
				? { status: "stopped", instanceId: event.instanceId }
				: { status: "error", instanceId: event.instanceId, error: `exit ${event.code}` };
		case "spawn-error":
			return { status: "error", instanceId: event.instanceId, error: event.error };
		case "stop":
			return { status: "stopped", instanceId: event.instanceId };
	}
}

/** A runtime is active when it is starting or running; active runtimes must not be relaunched. */
export function isRuntimeActive(state: Pick<RuntimeStatusState, "status"> | null | undefined): boolean {
	return state?.status === "running" || state?.status === "starting";
}

export function formatRuntimeStatus(state: RuntimeStatusState): string {
	return state.instanceId ? `${state.status} ${state.instanceId.slice(0, 8)}` : state.status;
}
