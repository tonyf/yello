import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/auth-client";

// Install the transport before Better Auth captures fetch at client creation.
const authFetch = vi.fn<typeof fetch>();

vi.stubGlobal("fetch", authFetch);

const { authClient } = await import("@/lib/auth-client");

const { AnalyticsProvider } = await import("./analytics-provider");

const { PostHog } = await import("posthog-js");

const { usePostHog } = await import("@posthog/react");

const sessionStore = authClient.$store.atoms.session;

const initialSessionState = sessionStore.get();

function sessionFor(userId: string, lifetime = 60_000): Session {
	const now = new Date();

	return {
		user: {
			id: userId,
			name: userId,
			email: `${userId}@example.com`,
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		},
		session: {
			id: `session-${userId}`,
			token: `token-${userId}`,
			userId,
			createdAt: now,
			updatedAt: now,
			expiresAt: new Date(Date.now() + lifetime),
		},
	};
}

function setSession(data: Session | null, isPending = false) {
	sessionStore.set({ ...initialSessionState, data, isPending });
}

function CaptureButton() {
	const posthog = usePostHog();

	return (
		<button type="button" onClick={() => posthog.capture("custom_button_clicked")}>
			Capture
		</button>
	);
}

describe("authenticated PostHog lifecycle", () => {
	const init = vi.spyOn(PostHog.prototype, "init");
	// Exercise the real SDK's initialization, capture, reset, and queues while
	// intercepting its final transport so tests never send analytics.
	const requests = vi.spyOn(PostHog.prototype, "_send_request").mockImplementation(() => {});
	const shutdown = vi.spyOn(PostHog.prototype, "shutdown");

	beforeEach(() => {
		vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "phc_test");
		vi.stubEnv("VITE_POSTHOG_HOST", "https://us.i.posthog.com");
		init.mockClear();
		requests.mockClear();
		shutdown.mockClear();
		authFetch.mockReset().mockImplementation(async () => Response.json(sessionStore.get().data));
		setSession(null);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllEnvs();
		vi.useRealTimers();
	});

	afterAll(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	async function initializedClient() {
		await waitFor(() => expect(init).toHaveBeenCalled());
		const client = init.mock.contexts.at(-1);

		if (!(client instanceof PostHog)) throw new Error("Expected an initialized PostHog client");

		return client;
	}

	it.each([false, true])(
		"does not initialize or send requests for an anonymous visitor (pending=%s)",
		async (pending) => {
			setSession(null, pending);
			render(
				<AnalyticsProvider>
					<p>Public page</p>
				</AnalyticsProvider>,
			);
			await act(() => vi.dynamicImportSettled());
			expect(screen.getByText("Public page")).toBeInTheDocument();
			expect(init).not.toHaveBeenCalled();
			expect(requests).not.toHaveBeenCalled();
		},
	);

	it("stays disabled without complete project configuration", async () => {
		vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "");
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		await act(() => vi.dynamicImportSettled());
		expect(init).not.toHaveBeenCalled();
	});

	it("uses the signed-in user ID from the first event and keeps ordinary session refreshes on the same client", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		const client = await initializedClient();
		expect(client.capture("button_clicked")?.properties.distinct_id).toBe("alice");
		expect(client.capture("$pageview")?.properties.$is_identified).toBe(true);
		await act(() => setSession(sessionFor("alice")));
		expect(init).toHaveBeenCalledTimes(1);
		expect(shutdown).not.toHaveBeenCalled();
	});

	it("stops synchronously when the session disappears and rejects later manual and automatic events", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<button type="button">Public action</button>
			</AnalyticsProvider>,
		);
		const client = await initializedClient();
		await act(() => {
			setSession(null);
			expect(client.is_capturing()).toBe(false);
			expect(client.capture("after_logout")).toBeUndefined();
		});

		expect(shutdown).toHaveBeenCalledTimes(1);
		const sent = requests.mock.calls.length;
		screen.getByRole("button").click();
		window.history.pushState({}, "", "/public");
		await act(() => vi.dynamicImportSettled());
		expect(requests).toHaveBeenCalledTimes(sent);
		expect(client.get_distinct_id()).not.toBe("alice");
	});

	it("provides the authenticated client to usePostHog", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<CaptureButton />
			</AnalyticsProvider>,
		);
		const client = await initializedClient();
		const capture = vi.spyOn(client, "capture");

		screen.getByRole("button", { name: "Capture" }).click();
		expect(capture).toHaveBeenCalledWith("custom_button_clicked");
	});

	it("clears the auth session on successful logout before a caller can navigate", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		const client = await initializedClient();
		authFetch.mockImplementation(async () => Response.json({ success: true }));
		await act(async () => {
			await authClient.signOut();
			expect(sessionStore.get().data).toBeNull();
			expect(client.is_capturing()).toBe(false);
		});
	});

	it("creates a fresh identity when another account signs in", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		const alice = await initializedClient();
		await act(() => setSession(sessionFor("bob")));
		await waitFor(() => expect(init).toHaveBeenCalledTimes(2));
		const bob = await initializedClient();
		expect(bob).not.toBe(alice);
		expect(bob.capture("button_clicked")?.properties.distinct_id).toBe("bob");
		expect(alice.capture("late_alice_event")).toBeUndefined();
	});

	it("keeps the signed-in client when logout fails", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		const client = await initializedClient();

		authFetch.mockImplementation(async (url) =>
			String(url).endsWith("/sign-out")
				? Response.json({ message: "Unavailable" }, { status: 503 })
				: Response.json(sessionStore.get().data),
		);
		await act(async () => {
			const result = await authClient.signOut();
			expect(result.error).toBeTruthy();
		});
		expect(client.capture("still_signed_in")?.properties.distinct_id).toBe("alice");
	});

	it("stops on a session error even when Better Auth retains stale user data", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		const client = await initializedClient();

		await act(() =>
			sessionStore.set({
				...sessionStore.get(),
				error: { message: "Session unavailable", status: 503, statusText: "Service Unavailable" },
			}),
		);
		expect(client.is_capturing()).toBe(false);
	});

	it("stops at session expiry even without another auth response", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		const client = await initializedClient();
		vi.useFakeTimers();
		await act(() => setSession(sessionFor("alice", 100)));
		await act(() => vi.advanceTimersByTimeAsync(101));
		expect(client.is_capturing()).toBe(false);
		expect(client.capture("expired_session")).toBeUndefined();
	});

	it("does not initialize an already expired session", async () => {
		setSession(sessionFor("alice", -1));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		await act(() => vi.dynamicImportSettled());
		expect(init).not.toHaveBeenCalled();
	});

	it("does not revive analytics after signing out while the SDK chunk is loading", async () => {
		setSession(sessionFor("alice"));
		render(
			<AnalyticsProvider>
				<p>Dashboard</p>
			</AnalyticsProvider>,
		);
		act(() => setSession(null));
		await act(() => vi.dynamicImportSettled());
		expect(init).not.toHaveBeenCalled();
	});

	it("initializes once under Strict Mode and stops on unmount", async () => {
		setSession(sessionFor("alice"));

		const view = render(
			<StrictMode>
				<AnalyticsProvider>
					<p>Dashboard</p>
				</AnalyticsProvider>
			</StrictMode>,
		);

		const client = await initializedClient();

		expect(init).toHaveBeenCalledTimes(1);
		view.unmount();
		expect(client.is_capturing()).toBe(false);
		expect(shutdown).toHaveBeenCalledTimes(1);
	});
});
