import { captureException } from "@sentry/react";
import type { PostHog } from "posthog-js";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { authClient } from "@/lib/auth-client";

type Analytics = { client: PostHog; userId: string };

const AnalyticsContext = createContext<PostHog | undefined>(undefined);

/** Absent until a signed-in user's SDK is ready; callers use optional capture. */
export function usePostHog() {
	return useContext(AnalyticsContext);
}

function currentUserId() {
	const { data, error, isPending } = authClient.$store.atoms.session.get();

	if (error || isPending || !data || !(new Date(data.session.expiresAt).getTime() > Date.now())) return undefined;

	return data.user.id;
}

function observeAnalytics(token: string, host: string, onChange: (analytics: Analytics | undefined) => void) {
	let trackedUserId: string | undefined;
	let generation = 0;
	let stopClient: (() => void) | undefined;
	let expiryTimer: ReturnType<typeof setTimeout> | undefined;

	const stop = () => {
		generation++;
		clearTimeout(expiryTimer);
		stopClient?.();
		stopClient = undefined;
		trackedUserId = undefined;
		onChange(undefined);
	};

	const start = (userId: string) => {
		trackedUserId = userId;
		const startedGeneration = generation;

		void import("@/lib/posthog-client")
			.then(({ createPostHog, stopPostHog }) => {
				// Ignore imports belonging to a session that ended or Strict Mode cleanup.
				if (startedGeneration !== generation) return;

				if (currentUserId() !== userId || authClient.$store.atoms.session.get().isRefetching) {
					trackedUserId = undefined;

					return;
				}

				const client = createPostHog(
					token,
					host,
					userId,
					() =>
						startedGeneration === generation &&
						!authClient.$store.atoms.session.get().isRefetching &&
						currentUserId() === userId,
				);

				stopClient = () => stopPostHog(client);
				onChange({ client, userId });
			})
			.catch((error) => {
				if (startedGeneration === generation) trackedUserId = undefined;
				captureException(error);
			});
	};

	const update = () => {
		const userId = currentUserId();
		const { data, isRefetching } = authClient.$store.atoms.session.get();

		if (!userId) {
			stop();

			return;
		}

		if (userId !== trackedUserId) {
			stop();

			// Retained user data must not initialize analytics before revalidation.
			if (isRefetching) return;

			start(userId);
		}

		clearTimeout(expiryTimer);

		if (data) expiryTimer = setTimeout(stop, new Date(data.session.expiresAt).getTime() - Date.now());
	};

	// Observe synchronously, including transitions React may batch into one render.
	const unsubscribe = authClient.$store.atoms.session.subscribe(update);

	return () => {
		unsubscribe();
		stop();
	};
}

/** PostHog is loaded and initialized only after Better Auth confirms a live session. */
export function AnalyticsProvider({ children }: { children: ReactNode }) {
	authClient.useSession();
	const userId = currentUserId();
	const [analytics, setAnalytics] = useState<Analytics>();
	const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN;
	const host = import.meta.env.VITE_POSTHOG_HOST;

	useEffect(() => {
		if (!token || !host) return;

		return observeAnalytics(token, host, setAnalytics);
	}, [token, host]);

	const client = analytics?.userId === userId && token && host ? analytics?.client : undefined;

	// Keep this context in place even when empty so analytics never remounts pages.
	return <AnalyticsContext value={client}>{children}</AnalyticsContext>;
}
