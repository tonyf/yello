import { ApiError, type ChatPresenceState, type PresenceSession } from "@yellobook/core";

export type CliPresenceApi = {
	createPresenceSession(body: {
		state?: ChatPresenceState;
		context?: { chatId?: string | null } | null;
	}): Promise<PresenceSession>;
	renewPresenceSession(
		sessionId: string,
		token: string,
		body: { state?: ChatPresenceState; context?: { chatId?: string | null } | null },
	): Promise<{ token: string | null; expiresAt: string | null }>;
	deletePresenceSession(sessionId: string, token: string): Promise<void>;
};

export type CliPresenceLease = {
	beat(): Promise<void>;
	markActive(chatId?: string | null): void;
	beginActivity(chatId?: string | null): () => void;
	stop(): Promise<void>;
};

type Activity = {
	chatId: string | null;
	order: number;
};

const DEFAULT_HEARTBEAT_MS = 20_000;
const DEFAULT_ACTIVE_WINDOW_MS = 60_000;
const STOP_TIMEOUT_MS = 1_000;

export function startChatFollowPresence(api: CliPresenceApi, chatId: string, follow: boolean) {
	if (!follow) return null;
	return startCliPresence(api, { contextChatId: chatId, initialState: "active" });
}

export function startGatewayPresence(api: CliPresenceApi) {
	return startCliPresence(api, { initialState: "idle" });
}

export function startCliPresence(
	api: CliPresenceApi,
	options: {
		contextChatId?: string | null;
		initialState?: "active" | "idle";
		heartbeatIntervalMs?: number;
		activeWindowMs?: number;
	} = {},
): CliPresenceLease {
	const baseChatId = options.contextChatId ?? null;
	const activeWindowMs = options.activeWindowMs ?? DEFAULT_ACTIVE_WINDOW_MS;
	const activities = new Map<number, Activity>();
	let nextActivityId = 0;
	let nextActivityOrder = 0;
	let transientActive = options.initialState === "active";
	let transientChatId = baseChatId;
	let lease: PresenceSession | null = null;
	let token: string | null = null;
	let heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_MS;
	let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
	let activeTimer: ReturnType<typeof setTimeout> | null = null;
	let inFlight: Promise<void> | null = null;
	let publishRequested = false;
	let stopped = false;

	function desiredPresence() {
		const active = [...activities.values()].sort((left, right) => right.order - left.order)[0];
		if (active) return { state: "active" as const, context: context(active.chatId) };
		if (transientActive) return { state: "active" as const, context: context(transientChatId) };
		return { state: "idle" as const, context: context(baseChatId) };
	}

	async function publishOnce() {
		const body = desiredPresence();
		try {
			if (!lease || !token) {
				lease = await api.createPresenceSession(body);
				token = lease.token;
				heartbeatIntervalMs = options.heartbeatIntervalMs ?? lease.heartbeatIntervalSeconds * 1000;
				return;
			}

			const renewed = await api.renewPresenceSession(lease.sessionId, token, body);
			if (renewed.token) token = renewed.token;
		} catch (error) {
			if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
				const staleLease = lease;
				const staleToken = token;
				lease = null;
				token = null;
				if (error.status === 403 && staleLease && staleToken) {
					await api.deletePresenceSession(staleLease.sessionId, staleToken).catch(() => {});
				}
				// Recreate immediately only when recovering an existing lease (expired token,
				// rejected context change). A failed create has nothing to recover: requeueing it
				// would spin the drain loop against a persistent 401/403, so wait for the next
				// heartbeat instead.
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
		markActive(chatId = baseChatId) {
			if (stopped) return;
			transientActive = true;
			transientChatId = chatId;
			scheduleIdle();
			void requestPublish();
		},
		beginActivity(chatId = baseChatId) {
			if (stopped) return () => {};
			const id = ++nextActivityId;
			activities.set(id, { chatId, order: ++nextActivityOrder });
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
			const currentToken = token;
			lease = null;
			token = null;
			if (currentLease && currentToken) {
				await settleWithin(
					api.deletePresenceSession(currentLease.sessionId, currentToken).catch(() => {}),
					STOP_TIMEOUT_MS,
				);
			}
		},
	};
}

function context(chatId: string | null) {
	return chatId ? { chatId } : null;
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
