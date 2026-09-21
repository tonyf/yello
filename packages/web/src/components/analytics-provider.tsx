import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { ANALYTICS_CONSENT_VERSION, type AnalyticsPreference } from "@yellobook/server/analytics";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import {
	analyticsPageForPath,
	analyticsPreferenceKey,
	analyticsUserId,
	fetchAnalyticsPreference,
} from "@/lib/analytics";
import {
	analyticsWithdrawalPending,
	analyticsWithdrawalMarkers,
	markAnalyticsWithdrawal,
	clearAnalyticsWithdrawals,
	useAnalyticsWithdrawalPending,
} from "@/lib/analytics-withdrawal";
import { api, parseApiResponse } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

type AnalyticsConsent = {
	preference: AnalyticsPreference | undefined;
	loading: boolean;
	withdrawalPending: boolean;
	saving: boolean;
	error: string | undefined;
	requiresReload: boolean;
	choose: (choice: "granted" | "denied") => Promise<void>;
	reload: () => void;
};

const AnalyticsContext = createContext<AnalyticsConsent | undefined>(undefined);

export function useAnalyticsConsent() {
	const consent = useContext(AnalyticsContext);

	if (!consent) throw new Error("Analytics consent requires AnalyticsProvider");

	return consent;
}

function preferenceErrorMessage({
	saveFailed,
	withdrawalPending,
	saving,
	loading,
	loadFailed,
	requiresReload,
}: {
	saveFailed: boolean;
	withdrawalPending: boolean;
	saving: boolean;
	loading: boolean;
	loadFailed: boolean;
	requiresReload: boolean;
}) {
	if (requiresReload) return "Yello was updated. Reload this page to use the current analytics settings.";

	if (saveFailed) return "Couldn't save your preference. Analytics stays off in this browser. Try saving again.";

	if (withdrawalPending && !saving && !loading)
		return "Your request to turn analytics off still needs to be saved for your account. Analytics is off in this browser.";

	if (loadFailed) return "Couldn't load your analytics preference. Analytics is off until it can be checked.";

	return undefined;
}

export function AnalyticsProvider({ children }: { children: ReactNode }) {
	const session = authClient.useSession();
	const userId = analyticsUserId();
	const queryClient = useQueryClient();
	const pathname = useRouterState({ select: (state) => state.location.pathname });

	const preference = useQuery({
		queryKey: analyticsPreferenceKey(userId),
		queryFn: ({ signal }) => fetchAnalyticsPreference(userId, signal),
		enabled: Boolean(userId),
		staleTime: 0,
		refetchOnWindowFocus: true,
		refetchInterval: 30_000,
	});

	const [saving, setSaving] = useState(false);
	const [failedChoice, setFailedChoice] = useState<{ userId: string; choice: "granted" | "denied" }>();
	const withdrawalPending = useAnalyticsWithdrawalPending(userId);
	const lastPage = useRef<string | undefined>(undefined);
	const channel = useRef<BroadcastChannel | undefined>(undefined);

	useEffect(() => {
		if (typeof BroadcastChannel === "undefined") return;
		const updates = new BroadcastChannel("yello-analytics-preference");
		channel.current = updates;
		updates.onmessage = (message: MessageEvent<unknown>) => {
			const owner = z.string().safeParse(message.data).data;

			if (!owner || owner !== analyticsUserId()) return;
			const key = analyticsPreferenceKey(owner);
			// A message can invalidate consent but never grant it.
			queryClient.setQueryData<AnalyticsPreference>(
				key,
				(previous) => previous && { ...previous, choice: "unknown" },
			);
			void queryClient.cancelQueries({ queryKey: key }).then(() => queryClient.invalidateQueries({ queryKey: key }));
		};

		return () => {
			updates.close();
			channel.current = undefined;
		};
	}, [queryClient]);

	async function choose(choice: "granted" | "denied") {
		const owner = analyticsUserId();
		const previous = queryClient.getQueryData<AnalyticsPreference>(analyticsPreferenceKey(owner));

		if (!owner || !previous || previous.userId !== owner || previous.version !== ANALYTICS_CONSENT_VERSION || saving)
			return;

		const markers = analyticsWithdrawalMarkers(owner);

		if (choice === "denied") markers.push(markAnalyticsWithdrawal(owner));
		setSaving(true);
		setFailedChoice(undefined);
		channel.current?.postMessage(owner);
		await queryClient.cancelQueries({ queryKey: analyticsPreferenceKey(owner) });

		if (analyticsUserId() !== owner) {
			setSaving(false);

			return;
		}

		try {
			const saved = await parseApiResponse(
				api.analytics.preference.$put({
					json: { userId: owner, choice, version: ANALYTICS_CONSENT_VERSION, revision: previous.revision },
				}),
			);

			queryClient.setQueryData(analyticsPreferenceKey(owner), saved);
			clearAnalyticsWithdrawals(markers);
			channel.current?.postMessage(owner);
		} catch {
			setFailedChoice({ userId: owner, choice });
		} finally {
			setSaving(false);
		}
	}

	const choice = preference.data?.choice;
	const revision = preference.data?.revision;
	const available = preference.data?.available;
	const requiresReload = Boolean(preference.data && preference.data.version !== ANALYTICS_CONSENT_VERSION);
	const preferenceError = preference.isError || preference.isPaused;
	const saveFailed = Boolean(failedChoice && failedChoice.userId === userId);
	const checkingSession = session.isPending || session.isRefetching;
	const loading = checkingSession || preference.isLoading;

	const error =
		!checkingSession && !userId
			? "Couldn't confirm your account. Analytics is off. Try again."
			: preferenceErrorMessage({
					saveFailed,
					withdrawalPending,
					saving,
					loading,
					loadFailed: preferenceError,
					requiresReload,
				});

	async function reloadPreference() {
		if (!analyticsUserId()) await session.refetch();
		const owner = analyticsUserId();

		if (!owner) return;

		try {
			await queryClient.fetchQuery({
				queryKey: analyticsPreferenceKey(owner),
				queryFn: ({ signal }) => fetchAnalyticsPreference(owner, signal),
				staleTime: 0,
			});
		} catch {
			// The preference query exposes the failure and keeps Retry available.
			return;
		}

		if (owner !== analyticsUserId()) return;

		if (analyticsWithdrawalPending(owner)) return choose("denied");

		if (failedChoice && failedChoice.userId === owner) return choose(failedChoice.choice);
	}

	useEffect(() => {
		const page = analyticsPageForPath(pathname);

		if (
			!userId ||
			!page ||
			!available ||
			choice !== "granted" ||
			!revision ||
			preferenceError ||
			requiresReload ||
			saving ||
			saveFailed ||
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
	}, [
		pathname,
		userId,
		choice,
		revision,
		available,
		preferenceError,
		requiresReload,
		saving,
		saveFailed,
		withdrawalPending,
	]);

	return (
		<AnalyticsContext
			value={{
				preference: userId ? preference.data : undefined,
				loading,
				withdrawalPending,
				saving,
				error,
				requiresReload,
				choose,
				reload: () => {
					if (requiresReload) {
						window.location.reload();

						return;
					}

					void reloadPreference();
				},
			}}
		>
			{children}
		</AnalyticsContext>
	);
}
