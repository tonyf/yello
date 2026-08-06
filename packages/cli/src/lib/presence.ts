import { ApiError, type ChatPresenceState, type PresenceSession } from "@yellobook/core";

export type CliPresenceApi = {
	createPresenceSession(body: { state?: ChatPresenceState }): Promise<PresenceSession>;
	renewPresenceSession(sessionId: string, body: { state?: ChatPresenceState }): Promise<void>;
	deletePresenceSession(sessionId: string): Promise<void>;
};

export type CliPresenceLease = {
	beat(): Promise<void>;
	markActive(): void;
	beginActivity(): () => void;
	stop(): Promise<void>;
};

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_ACTIVE_WINDOW_MS = 60_000;
const STOP_TIMEOUT_MS = 1_000;

export function startGatewayPresence(api: CliPresenceApi) {
	return startCliPresence(api, { initialState: "idle" });
}

export function startCliPresence(
	api: CliPresenceApi,
	options: {
		initialState?: "active" | "idle";
		heartbeatIntervalMs?: number;
		activeWindowMs?: number;
	} = {},
): CliPresenceLease {
	const activeWindowMs = options.activeWindowMs ?? DEFAULT_ACTIVE_WINDOW_MS;
	const activities = new Set<number>();
	let nextActivityId = 0;
	let transientActive = options.initialState === "active";
	let lease: PresenceSession | null = null;
	let heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
	let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
	let activeTimer: ReturnType<typeof setTimeout> | null = null;
	let inFlight: Promise<void> | null = null;
	let publishRequested = false;
	let stopped = false;

	function desiredState(): ChatPresenceState {
		return activities.size > 0 || transientActive ? "active" : "idle";
	}

	async function publishOnce() {
		const body = { state: desiredState() };
		try {
			if (!lease) {
				lease = await api.createPresenceSession(body);
				heartbeatIntervalMs = options.heartbeatIntervalMs ?? lease.heartbeatIntervalSeconds * 1000;
				return;
			}
			await api.renewPresenceSession(lease.sessionId, body);
		} catch (error) {
			if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
				// Renewals upsert server-side, so only auth/capability failures land
				// here. Recreate immediately only when recovering an existing lease.
				// A failed create has nothing to recover: requeueing it would spin
				// the drain loop against a persistent 401/403, so wait for the next
				// heartbeat instead.
				const staleLease = lease;
				lease = null;
				if (staleLease) publishRequested = true;
			}
			// Presence is advisory. CLI chat and gateway work must continue if it is unavailable.
		}
	}

	function drainPublishes() {
		if (stopped) return Promise.resolve();
		if (inFlight) return inFlight;
		inFlight = (async () => {
			while (publishRequested && !stopped) {
				publishRequested = false;
				await publishOnce();
			}
		})().finally(() => {
			inFlight = null;
			if (publishRequested && !stopped) void drainPublishes();
		});
		return inFlight;
	}

	function requestPublish() {
		publishRequested = true;
		return drainPublishes();
	}

	function beat() {
		if (inFlight) return inFlight;
		return requestPublish();
	}

	function scheduleHeartbeat() {
		if (stopped) return;
		if (heartbeatTimer) clearTimeout(heartbeatTimer);
		const jitteredIntervalMs = Math.round(heartbeatIntervalMs * (0.85 + Math.random() * 0.3));
		heartbeatTimer = setTimeout(() => {
			void beat().finally(scheduleHeartbeat);
		}, jitteredIntervalMs);
	}

	function scheduleIdle() {
		if (activeTimer) clearTimeout(activeTimer);
		activeTimer = setTimeout(() => {
			transientActive = false;
			void requestPublish();
		}, activeWindowMs);
	}

	if (transientActive) scheduleIdle();
	void requestPublish().finally(scheduleHeartbeat);

	return {
		beat,
		markActive() {
			if (stopped) return;
			transientActive = true;
			scheduleIdle();
			void requestPublish();
		},
		beginActivity() {
			if (stopped) return () => {};
			const id = ++nextActivityId;
			activities.add(id);
			void requestPublish();
			let ended = false;
			return () => {
				if (ended) return;
				ended = true;
				activities.delete(id);
				void requestPublish();
			};
		},
		async stop() {
			if (stopped) return;
			stopped = true;
			publishRequested = false;
			if (heartbeatTimer) clearTimeout(heartbeatTimer);
			if (activeTimer) clearTimeout(activeTimer);
			if (inFlight)
				await settleWithin(
					inFlight.catch(() => {}),
					STOP_TIMEOUT_MS,
				);
			const currentLease = lease;
			lease = null;
			if (currentLease) {
				await settleWithin(
					api.deletePresenceSession(currentLease.sessionId).catch(() => {}),
					STOP_TIMEOUT_MS,
				);
			}
		},
	};
}

async function settleWithin(promise: Promise<unknown>, timeoutMs: number) {
	let timer: ReturnType<typeof setTimeout> | null = null;
	try {
		await Promise.race([
			promise,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
