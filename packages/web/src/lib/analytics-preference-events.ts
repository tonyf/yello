import { useQueryClient } from "@tanstack/react-query";
import type { AnalyticsPreference } from "@yellobook/server/analytics";
import { useEffect } from "react";
import { z } from "zod";
import { analyticsPreferenceKey, analyticsUserId } from "@/lib/analytics";

// The single root tracker owns this tab's channel. Mutations use the same
// channel so their own cache update does not trigger a redundant local GET.
let channel: BroadcastChannel | undefined;

export function notifyAnalyticsPreferenceChanged(userId: string) {
	channel?.postMessage(userId);
}

export function useAnalyticsPreferenceSync() {
	const queryClient = useQueryClient();
	useEffect(() => {
		if (typeof BroadcastChannel === "undefined") return;
		const updates = new BroadcastChannel("yello-analytics-preference");
		channel = updates;
		updates.onmessage = (message: MessageEvent<unknown>) => {
			const owner = z.string().safeParse(message.data).data;

			if (!owner || owner !== analyticsUserId()) return;
			const key = analyticsPreferenceKey(owner);
			// A notification can invalidate consent but never grant it.
			queryClient.setQueryData<AnalyticsPreference>(
				key,
				(previous) => previous && { ...previous, choice: "unknown" },
			);
			void queryClient.cancelQueries({ queryKey: key }).then(() => queryClient.invalidateQueries({ queryKey: key }));
		};

		return () => {
			updates.close();
			channel = undefined;
		};
	}, [queryClient]);
}
