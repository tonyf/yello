import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { type AnalyticsPreference } from "@yellobook/server/analytics";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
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
	saving: boolean;
	choose: (choice: "granted" | "denied") => Promise<void>;
};

const AnalyticsContext = createContext<AnalyticsConsent | undefined>(undefined);

export function useAnalyticsConsent() {
	const consent = useContext(AnalyticsContext);

	if (!consent) throw new Error("Analytics consent requires AnalyticsProvider");

	return consent;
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

		if (!owner || !previous || previous.userId !== owner || saving) return;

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
					json: { userId: owner, choice, version: previous.version, revision: previous.revision },
				}),
			);

			queryClient.setQueryData(analyticsPreferenceKey(owner), saved);
			clearAnalyticsWithdrawals(markers);
			channel.current?.postMessage(owner);
		} catch {
			setFailedChoice({ userId: owner, choice });
			toast.error("Couldn’t save your analytics preference.");
			void queryClient.invalidateQueries({ queryKey: analyticsPreferenceKey(owner) });
		} finally {
			setSaving(false);
		}
	}

	const choice = preference.data?.choice;
	const revision = preference.data?.revision;
	const available = preference.data?.available;
	const preferenceError = preference.isError || preference.isPaused;
	const saveFailed = Boolean(failedChoice && failedChoice.userId === userId);
	const checkingSession = session.isPending || session.isRefetching;
	const loading = checkingSession || preference.isLoading;

	useEffect(() => {
		if (userId && preference.error) toast.error("Couldn’t load your analytics preference.");
	}, [userId, preference.error]);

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
	}, [pathname, userId, choice, revision, available, preferenceError, saving, saveFailed, withdrawalPending]);

	return (
		<AnalyticsContext
			value={{
				preference: userId ? preference.data : undefined,
				loading,
				saving,
				choose,
			}}
		>
			{children}
		</AnalyticsContext>
	);
}
