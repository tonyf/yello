import { useSyncExternalStore } from "react";

const PREFIX = "yello:analytics-withdrawal:";

const CHANGED = "yello-analytics-withdrawal-changed";

const memoryOnly = new Set<string>();

/** Necessary preference storage, never an analytics identity or event queue. */
export function analyticsWithdrawalMarkers(userId: string) {
	const prefix = `${PREFIX}${userId}:`;
	const markers = new Set([...memoryOnly].filter((key) => key.startsWith(prefix)));

	try {
		for (let index = 0; index < localStorage.length; index++) {
			const key = localStorage.key(index);

			if (key?.startsWith(prefix)) markers.add(key);
		}
	} catch {
		// Browsers can deny all storage; retain refusals for this page lifetime.
	}

	return [...markers];
}

export function analyticsWithdrawalPending(userId: string | undefined) {
	return Boolean(userId && analyticsWithdrawalMarkers(userId).length);
}

export function markAnalyticsWithdrawal(userId: string) {
	const key = `${PREFIX}${userId}:${crypto.randomUUID()}`;

	try {
		localStorage.setItem(key, "pending");
	} catch {
		memoryOnly.add(key);
	}

	window.dispatchEvent(new Event(CHANGED));

	return key;
}

/** Clear only refusals observed by this choice; another tab can add a newer one. */
export function clearAnalyticsWithdrawals(markers: string[]) {
	for (const key of markers) {
		try {
			localStorage.removeItem(key);
			memoryOnly.delete(key);
		} catch {
			// Preserve an unreadable persisted refusal; only page-local ones can clear.
			memoryOnly.delete(key);
		}
	}

	window.dispatchEvent(new Event(CHANGED));
}

function subscribe(onChange: () => void) {
	window.addEventListener("storage", onChange);
	window.addEventListener(CHANGED, onChange);

	return () => {
		window.removeEventListener("storage", onChange);
		window.removeEventListener(CHANGED, onChange);
	};
}

export function useAnalyticsWithdrawalPending(userId: string | undefined) {
	return useSyncExternalStore(
		subscribe,
		() => analyticsWithdrawalPending(userId),
		() => false,
	);
}
