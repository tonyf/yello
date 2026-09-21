import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AnalyticsPreference } from "@yellobook/server/analytics";
import { analyticsPreferenceKey, analyticsUserId, fetchAnalyticsPreference } from "@/lib/analytics";
import { notifyAnalyticsPreferenceChanged } from "@/lib/analytics-preference-events";
import {
	analyticsWithdrawalMarkers,
	clearAnalyticsWithdrawals,
	markAnalyticsWithdrawal,
} from "@/lib/analytics-withdrawal";
import { api, parseApiResponse } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

export const analyticsMutationKey = (userId: string | undefined) => ["update-analytics-preference", userId] as const;

export function useAnalyticsPreference(refetchOnMount: boolean | "always" = true) {
	authClient.useSession();

	const userId = analyticsUserId();

	const query = useQuery({
		queryKey: analyticsPreferenceKey(userId),
		queryFn: ({ signal }) => fetchAnalyticsPreference(userId, signal),
		enabled: Boolean(userId),
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		refetchOnMount,
	});

	return { ...query, userId };
}

type PreferenceUpdate = { preference: AnalyticsPreference; choice: "granted" | "denied" };

export function useUpdateAnalyticsPreference(userId: string | undefined) {
	const queryClient = useQueryClient();

	return useMutation({
		mutationKey: analyticsMutationKey(userId),
		onMutate: async ({ preference, choice }: PreferenceUpdate) => {
			if (analyticsUserId() !== preference.userId) throw new Error("The signed-in account changed");
			const markers = analyticsWithdrawalMarkers(preference.userId);

			if (choice === "denied") markers.push(markAnalyticsWithdrawal(preference.userId));
			await queryClient.cancelQueries({ queryKey: analyticsPreferenceKey(preference.userId) });

			return markers;
		},
		mutationFn: ({ preference, choice }: PreferenceUpdate) => {
			if (analyticsUserId() !== preference.userId) throw new Error("The signed-in account changed");

			return parseApiResponse(
				api.analytics.preference.$put({
					json: { userId: preference.userId, choice, version: preference.version, revision: preference.revision },
				}),
			);
		},
		onSuccess: (saved, _variables, markers) => {
			queryClient.setQueryData(analyticsPreferenceKey(saved.userId), saved);
			clearAnalyticsWithdrawals(markers ?? []);
			notifyAnalyticsPreferenceChanged(saved.userId);
		},
		onError: (_error, { preference }) =>
			queryClient.invalidateQueries({ queryKey: analyticsPreferenceKey(preference.userId) }),
	});
}
