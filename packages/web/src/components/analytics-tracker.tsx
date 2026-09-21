import { useIsMutating } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { analyticsPageForPath, analyticsUserId } from "@/lib/analytics";
import { useAnalyticsPreferenceSync } from "@/lib/analytics-preference-events";
import { analyticsMutationKey, useAnalyticsPreference } from "@/lib/analytics-queries";
import { analyticsWithdrawalPending, useAnalyticsWithdrawalPending } from "@/lib/analytics-withdrawal";
import { api } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

export function AnalyticsTracker() {
	const { userId, ...preference } = useAnalyticsPreference();
	const pathname = useRouterState({ select: (state) => state.location.pathname });
	const saving = useIsMutating({ mutationKey: analyticsMutationKey(userId) }) > 0;
	const withdrawalPending = useAnalyticsWithdrawalPending(userId);
	const lastPage = useRef<string | undefined>(undefined);
	const choice = preference.data?.choice;
	const revision = preference.data?.revision;
	const available = preference.data?.available;
	const preferenceError = preference.isError || preference.isPaused;
	useAnalyticsPreferenceSync();

	useEffect(() => {
		const page = analyticsPageForPath(pathname);

		if (
			!userId ||
			!page ||
			!available ||
			choice !== "granted" ||
			!revision ||
			preferenceError ||
			saving ||
			withdrawalPending ||
			analyticsWithdrawalPending(userId) ||
			analyticsUserId() !== userId
		)
			return;
		const visit = `${authClient.$store.atoms.session.get().data?.session.id}:${revision}:${pathname}`;

		if (lastPage.current === visit) return;
		lastPage.current = visit;
		const controller = new AbortController();
		// Capture only the current page after consent; never replay earlier visits.
		void api.analytics.capture
			.$post(
				{ json: { userId, revision, data: { event: "page_view", page } } },
				{ init: { signal: controller.signal } },
			)
			.catch(() => {
				// Optional analytics is best effort; failed events are never retried.
			});

		const unsubscribe = authClient.$store.atoms.session.subscribe(() => {
			if (analyticsUserId() !== userId) controller.abort();
		});

		return () => {
			controller.abort();
			unsubscribe();
		};
	}, [pathname, userId, choice, revision, available, preferenceError, saving, withdrawalPending]);

	return null;
}
