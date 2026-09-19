import type { PostHogProvider } from "@posthog/react";
import { captureException } from "@sentry/react";
import type { PostHog } from "posthog-js";
import { useEffect, useState, type ReactNode } from "react";
import { authClient } from "@/lib/auth-client";

type Analytics = { client: PostHog; Provider: typeof PostHogProvider; userId: string };

function currentUserId() {
	const { data, error, isPending } = authClient.$store.atoms.session.get();

	if (error || isPending || !data || !(new Date(data.session.expiresAt).getTime() > Date.now())) return undefined;

	return data.user.id;
}

/** PostHog is loaded and initialized only after Better Auth confirms a live session. */
export function AnalyticsProvider({ children }: { children: ReactNode }) {
	authClient.useSession();
	const userId = currentUserId();
	const [analytics, setAnalytics] = useState<Analytics>();
	const token = import.meta.env.VITE_POSTHOG_PROJECT_TOKEN;
	const host = import.meta.env.VITE_POSTHOG_HOST;

	useEffect(() => {
		if (!userId || !token || !host) return;

		let disposed = false;
		let client: PostHog | undefined;
		let stopClient: (() => void) | undefined;
		let expiryTimer: ReturnType<typeof setTimeout> | undefined;

		const stop = () => {
			if (disposed) return;

			disposed = true;
			clearTimeout(expiryTimer);

			stopClient?.();
			setAnalytics((current) => (current?.client === client ? undefined : current));
		};

		const checkSession = () => {
			clearTimeout(expiryTimer);

			if (currentUserId() !== userId) {
				stop();

				return;
			}

			const session = authClient.$store.atoms.session.get().data?.session;

			if (session) expiryTimer = setTimeout(stop, new Date(session.expiresAt).getTime() - Date.now());
		};

		// This synchronous listener closes the gap before React commits a sign-out.
		const unsubscribe = authClient.$store.atoms.session.listen(checkSession);
		checkSession();

		void import("@/lib/posthog-client")
			.then(({ createPostHog, stopPostHog, PostHogProvider: Provider }) => {
				// Sign-out or Strict Mode cleanup may happen while the chunk is loading.
				if (disposed || currentUserId() !== userId) return;

				const signedInClient = createPostHog(token, host, userId, () => !disposed && currentUserId() === userId);
				client = signedInClient;
				stopClient = () => stopPostHog(signedInClient);
				setAnalytics({ client, Provider, userId });
			})
			.catch(captureException);

		return () => {
			unsubscribe();
			stop();
		};
	}, [userId, token, host]);

	if (!analytics || analytics.userId !== userId || !token || !host) return children;

	const { Provider, client } = analytics;

	return <Provider client={client}>{children}</Provider>;
}
