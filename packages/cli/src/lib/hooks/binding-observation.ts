export type BindingObservation =
	| { kind: "current" }
	| { kind: "changed" | "invalid"; error: unknown }
	| { kind: "replaced" };

/** Both timer and request paths consume this observation once, inside the same error boundary. */
export function refreshBinding(ports: {
	owned(): boolean;
	observe(): BindingObservation;
	invalidate(cause: unknown): void;
	clear(): void;
	rotate(): void;
	stop(): void;
}) {
	try {
		if (!ports.owned()) {
			ports.stop();

			return;
		}

		const observation = ports.observe();

		if (observation.kind === "current") return;

		if (observation.kind === "replaced") {
			ports.stop();

			return;
		}

		ports.invalidate(observation.error);
		ports.clear();

		if (observation.kind === "changed") ports.rotate();
	} catch {
		// Unreadable ownership evidence cannot authorize overwriting a registration.
		try {
			ports.stop();
		} catch {
			/* A shutdown callback must not escape a timer or request. */
		}
	}
}
