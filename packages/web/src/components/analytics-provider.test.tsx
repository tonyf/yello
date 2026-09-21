import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AnalyticsPreference } from "@yellobook/server/analytics";
import { ANALYTICS_CONSENT_VERSION } from "@yellobook/server/analytics";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ pathname: "/dashboard/chats" }));

vi.mock("@tanstack/react-router", () => ({
	useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => string }) =>
		select({ location: { pathname: router.pathname } }),
	Link: ({ children }: { children: ReactNode }) => <a href="/legal/privacy">{children}</a>,
}));

const transport = vi.fn<typeof fetch>();

vi.stubGlobal("fetch", transport);

const { authClient } = await import("@/lib/auth-client");

const { analyticsPreferenceKey } = await import("@/lib/analytics");

const { AnalyticsProvider } = await import("./analytics-provider");

const { PrivacySettings } = await import("./analytics-consent");

const sessionStore = authClient.$store.atoms.session;

const initialSessionState = sessionStore.get();

const preferences = new Map<string, AnalyticsPreference>();

const storedPreferences = new Map<string, string>();

const alice = "10000000-0000-4000-8000-000000000001";

const bob = "10000000-0000-4000-8000-000000000002";

let queryClient: QueryClient;

let failSave = false;

let failLoad = false;

let sent: unknown[];

function sessionFor(userId: string, lifetime = 60_000): Session {
	const now = new Date();

	return {
		user: {
			id: userId,
			name: userId,
			email: `${userId}@example.test`,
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

function unknown(userId = alice): AnalyticsPreference {
	return {
		userId,
		choice: "unknown",
		revision: null,
		version: ANALYTICS_CONSENT_VERSION,
		updatedAt: null,
		available: true,
	};
}

function grant(): AnalyticsPreference {
	return { ...unknown(), choice: "granted", revision: crypto.randomUUID(), updatedAt: new Date().toISOString() };
}

function view() {
	return (
		<QueryClientProvider client={queryClient}>
			<AnalyticsProvider>
				<p>Product remains available</p>
				<PrivacySettings />
			</AnalyticsProvider>
		</QueryClientProvider>
	);
}

async function enabledAnalyticsSwitch() {
	const control = await screen.findByRole("switch", { name: "Browser analytics" });
	await waitFor(() => expect(control).toBeEnabled());

	return control;
}

class TestChannel {
	static instances: TestChannel[] = [];
	onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
	constructor(readonly name: string) {
		TestChannel.instances.push(this);
	}
	postMessage(data: unknown) {
		for (const peer of TestChannel.instances)
			if (peer !== this && peer.name === this.name) peer.onmessage?.({ data } as MessageEvent<unknown>);
	}
	close() {
		TestChannel.instances = TestChannel.instances.filter((entry) => entry !== this);
	}
}

beforeEach(() => {
	sent = [];
	failSave = false;
	failLoad = false;
	preferences.clear();
	storedPreferences.clear();
	vi.stubGlobal("localStorage", {
		get length() {
			return storedPreferences.size;
		},
		key: (index: number) => [...storedPreferences.keys()][index] ?? null,
		getItem: (key: string) => storedPreferences.get(key) ?? null,
		setItem: (key: string, value: string) => storedPreferences.set(key, value),
		removeItem: (key: string) => storedPreferences.delete(key),
	});
	TestChannel.instances = [];
	vi.stubGlobal("BroadcastChannel", TestChannel);
	queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
	router.pathname = "/dashboard/chats";
	setSession(null);
	transport.mockReset().mockImplementation(async (input, options) => {
		const path = new URL(String(input), "http://localhost").pathname;
		const owner = sessionStore.get().data?.user.id;

		if (path.endsWith("/sign-out")) return Response.json({ success: true });

		if (path.endsWith("/get-session")) return Response.json(sessionStore.get().data);

		if (path.endsWith("/analytics/preference")) {
			if (!owner) return Response.json({ error: "Unauthorized" }, { status: 401 });

			if (options?.method === "PUT") {
				if (failSave) return Response.json({ error: "Unavailable" }, { status: 503 });
				const body = JSON.parse(String(options.body));

				const saved: AnalyticsPreference = {
					...unknown(owner),
					choice: body.choice,
					revision: crypto.randomUUID(),
					updatedAt: new Date().toISOString(),
				};

				preferences.set(owner, saved);

				return Response.json(saved);
			}

			if (failLoad) return Response.json({ error: "Unavailable" }, { status: 503 });

			return Response.json(preferences.get(owner) ?? unknown(owner));
		}

		if (path.endsWith("/analytics/capture")) {
			sent.push(JSON.parse(String(options?.body)));

			return Response.json({ captured: true });
		}

		return Response.json({});
	});
});

afterEach(() => {
	cleanup();
	queryClient.clear();
	onlineManager.setOnline(true);
});

it("shows an actionable error while the preference request is paused offline", async () => {
	setSession(sessionFor(alice));
	onlineManager.setOnline(false);
	render(view());
	await screen.findByRole("alert");
	expect(screen.queryByText("Loading your preference…")).not.toBeInTheDocument();
	expect(screen.getByRole("switch")).toBeDisabled();
	expect(sent).toHaveLength(0);
	await act(async () => onlineManager.setOnline(true));
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	expect(sent).toHaveLength(0);
});

afterAll(() => {
	vi.unstubAllGlobals();
});

describe("optional product analytics", () => {
	it.each([false, true])("never requests analytics for a signed-out visitor (pending=%s)", async (pending) => {
		setSession(null, pending);
		render(view());
		await act(async () => {});
		expect(screen.getByText("Product remains available")).toBeVisible();
		expect(transport.mock.calls.filter(([url]) => String(url).includes("/analytics/"))).toHaveLength(0);
	});

	it("saves explicit consent before sending only the current page", async () => {
		setSession(sessionFor(alice));
		const rendered = render(view());
		await enabledAnalyticsSwitch();
		router.pathname = "/dashboard/agents/private-agent-id?secret=hidden#token";
		rendered.rerender(view());
		expect(sent).toHaveLength(0);
		fireEvent.click(screen.getByRole("switch", { name: "Browser analytics" }));
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(preferences.get(alice)?.choice).toBe("granted");
		expect(sent[0]).toEqual({
			userId: alice,
			revision: preferences.get(alice)?.revision,
			data: { event: "page_view", page: "agent" },
		});
		expect(screen.getByRole("switch", { name: "Browser analytics" })).toBeChecked();
		expect(transport.mock.calls.every(([url]) => !String(url).includes("posthog.com"))).toBe(true);
	});

	it("stops on withdrawal and offers the persistent personal setting", async () => {
		preferences.set(alice, grant());
		setSession(sessionFor(alice));
		const rendered = render(view());
		await waitFor(() => expect(sent).toHaveLength(1));
		fireEvent.click(screen.getByRole("switch", { name: "Browser analytics" }));
		await waitFor(() => expect(preferences.get(alice)?.choice).toBe("denied"));
		router.pathname = "/dashboard/activity";
		rendered.rerender(view());
		expect(sent).toHaveLength(1);
		expect(screen.getByRole("switch")).not.toBeChecked();
		expect(screen.queryByText("Off for your account.")).not.toBeInTheDocument();
	});

	it("fails closed on load errors and unavailable provider configuration", async () => {
		setSession(sessionFor(alice));
		failLoad = true;
		render(view());
		await screen.findByRole("alert");
		expect(sent).toHaveLength(0);
		failLoad = false;
		preferences.set(alice, { ...grant(), available: false });
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await screen.findByText("Your choice is saved. Browser analytics collection is currently paused.");
		expect(sent).toHaveLength(0);
	});

	it("keeps a failed withdrawal off locally and lets the user retry the same choice", async () => {
		preferences.set(alice, grant());
		setSession(sessionFor(alice));
		const rendered = render(view());
		await waitFor(() => expect(sent).toHaveLength(1));
		failSave = true;
		fireEvent.click(screen.getByRole("switch"));
		await screen.findByRole("alert");
		router.pathname = "/dashboard/activity";
		rendered.rerender(view());
		expect(sent).toHaveLength(1);
		expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save your preference");
		failSave = false;
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await waitFor(() => expect(preferences.get(alice)?.choice).toBe("denied"));
		expect(sent).toHaveLength(1);
	});

	it("does not transfer consent to another signed-in account", async () => {
		preferences.set(alice, grant());
		setSession(sessionFor(alice));
		render(view());
		await waitFor(() => expect(sent).toHaveLength(1));
		await act(async () => setSession(sessionFor(bob)));
		await enabledAnalyticsSwitch();
		expect(sent).toHaveLength(1);
	});

	it.each(["logout", "expiry", "revalidation"])("stops on %s", async (transition) => {
		preferences.set(alice, grant());
		setSession(sessionFor(alice));
		const rendered = render(view());
		await waitFor(() => expect(sent).toHaveLength(1));
		await act(async () => {
			if (transition === "logout") await authClient.signOut();

			if (transition === "expiry") setSession(sessionFor(alice, -1));

			if (transition === "revalidation") sessionStore.set({ ...sessionStore.get(), isRefetching: true });
		});
		router.pathname = "/dashboard/agents";
		rendered.rerender(view());
		expect(sent).toHaveLength(1);
	});

	it("refreshes cross-tab changes from the server and never trusts a message as consent", async () => {
		preferences.set(alice, grant());
		setSession(sessionFor(alice));
		const rendered = render(view());
		await waitFor(() => expect(sent).toHaveLength(1));
		preferences.set(alice, { ...grant(), choice: "denied" });
		const otherTab = new TestChannel("yello-analytics-preference");
		await act(async () => otherTab.postMessage(alice));
		await waitFor(() => expect(screen.getByRole("switch")).not.toBeChecked());
		router.pathname = "/dashboard/agents";
		rendered.rerender(view());
		expect(sent).toHaveLength(1);
		await act(async () => otherTab.postMessage({ userId: alice, choice: "granted" }));
		expect(sent).toHaveLength(1);
	});

	it("does not recapture the page when the same preference refreshes", async () => {
		preferences.set(alice, grant());
		setSession(sessionFor(alice));
		render(view());
		await waitFor(() => expect(sent).toHaveLength(1));
		await act(async () => {
			await queryClient.invalidateQueries({ queryKey: analyticsPreferenceKey(alice) });
		});
		expect(sent).toHaveLength(1);
	});
});

it("does not submit an account's consent after the session changes during cancellation", async () => {
	setSession(sessionFor(alice));
	render(view());
	await enabledAnalyticsSwitch();

	const cancellation = vi.spyOn(queryClient, "cancelQueries").mockImplementationOnce(async () => {
		setSession(sessionFor(bob));
	});

	fireEvent.click(screen.getByRole("switch", { name: "Browser analytics" }));
	await waitFor(() => expect(cancellation).toHaveBeenCalled());
	await act(async () => {});
	expect(preferences.get(alice)).toBeUndefined();
	expect(preferences.get(bob)).toBeUndefined();
	expect(transport.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(0);
	cancellation.mockRestore();
});

it("retains a failed withdrawal across a complete provider remount", async () => {
	preferences.set(alice, grant());
	setSession(sessionFor(alice));
	render(view());
	await waitFor(() => expect(sent).toHaveLength(1));
	failSave = true;
	fireEvent.click(screen.getByRole("switch"));
	await screen.findByRole("alert");
	cleanup();
	queryClient.clear();
	queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	sent = [];
	render(view());
	await screen.findByRole("alert");
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	expect(preferences.get(alice)?.choice).toBe("granted");
	expect(screen.getByRole("switch")).not.toBeChecked();
	expect(sent).toHaveLength(0);
	failSave = false;
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(preferences.get(alice)?.choice).toBe("denied"));
	expect(sent).toHaveLength(0);
});

it("honors another tab's pending withdrawal while the server still holds the old grant", async () => {
	preferences.set(alice, grant());
	setSession(sessionFor(alice));
	const rendered = render(view());
	await waitFor(() => expect(sent).toHaveLength(1));
	await act(async () => {
		localStorage.setItem(`yello:analytics-withdrawal:${alice}:other-tab`, "pending");
		window.dispatchEvent(
			new StorageEvent("storage", { key: `yello:analytics-withdrawal:${alice}:other-tab`, newValue: "pending" }),
		);
		new TestChannel("yello-analytics-preference").postMessage(alice);
	});
	await screen.findByRole("alert");
	router.pathname = "/dashboard/activity";
	rendered.rerender(view());
	expect(sent).toHaveLength(1);
	expect(screen.getByRole("switch")).not.toBeChecked();
});

it("preserves a newer refusal when an older opt-in response arrives", async () => {
	setSession(sessionFor(alice));
	render(view());
	await enabledAnalyticsSwitch();
	const originalTransport = transport.getMockImplementation()!;
	let finishGrant: (() => void) | undefined;
	transport.mockImplementation(async (input, options) => {
		const response = await originalTransport(input, options);

		if (options?.method === "PUT") {
			await new Promise<void>((resolve) => {
				finishGrant = resolve;
			});
		}

		return response;
	});
	fireEvent.click(screen.getByRole("switch", { name: "Browser analytics" }));
	await waitFor(() => expect(finishGrant).toBeDefined());
	// A second tab sees the committed grant, but its newer withdrawal cannot save.
	const marker = `yello:analytics-withdrawal:${alice}:newer-refusal`;
	await act(async () => {
		localStorage.setItem(marker, "pending");
		window.dispatchEvent(new StorageEvent("storage", { key: marker, newValue: "pending" }));
		finishGrant!();
	});
	await screen.findByRole("alert");
	expect(localStorage.getItem(marker)).toBe("pending");
	expect(sent).toHaveLength(0);
	cleanup();
	queryClient.clear();
	render(view());
	await screen.findByRole("alert");
	expect(sent).toHaveLength(0);
});

it("does not clear a newer refusal using an old denied preference in the cache", async () => {
	setSession(sessionFor(alice));
	queryClient.setQueryData(analyticsPreferenceKey(alice), { ...grant(), choice: "denied" });
	preferences.set(alice, grant());
	const marker = `yello:analytics-withdrawal:${alice}:newer-refusal`;
	localStorage.setItem(marker, "pending");
	render(view());
	await screen.findByRole("alert");
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	expect(localStorage.getItem(marker)).toBe("pending");
	expect(screen.getByRole("switch")).not.toBeChecked();
	expect(sent).toHaveLength(0);
});

it("reports a failed account check and retries the session before loading its preference", async () => {
	setSession(sessionFor(alice));
	render(view());
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	await act(async () => {
		sessionStore.set({
			...sessionStore.get(),
			error: { message: "Failed to fetch", status: 0, statusText: "Network error" },
			isPending: false,
			isRefetching: false,
		});
	});
	await screen.findByRole("alert");
	expect(screen.queryByText("Loading your preference…")).not.toBeInTheDocument();
	expect(screen.getByRole("switch")).toBeDisabled();
	expect(sent).toHaveLength(0);
	const requestsBeforeRetry = transport.mock.calls.length;
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	const retried = transport.mock.calls.slice(requestsBeforeRetry).map(([url]) => String(url));
	expect(retried.some((url) => url.endsWith("/get-session"))).toBe(true);
	expect(retried.some((url) => url.includes(`/analytics/preference?userId=${alice}`))).toBe(true);
	expect(sent).toHaveLength(0);
});

it("lets the account choose analytics while collection is unavailable", async () => {
	preferences.set(alice, { ...unknown(), available: false });
	setSession(sessionFor(alice));
	const originalTransport = transport.getMockImplementation()!;
	transport.mockImplementation(async (input, options) => {
		const response = await originalTransport(input, options);

		if (String(input).includes("/analytics/preference")) {
			const preference = { ...(await response.json()), available: false };
			preferences.set(alice, preference);

			return Response.json(preference);
		}

		return response;
	});
	render(view());
	await waitFor(() => expect(screen.getByRole("switch", { name: "Browser analytics" })).toBeEnabled());
	fireEvent.click(screen.getByRole("switch"));
	await screen.findByText("Your choice is saved. Browser analytics collection is currently paused.");
	expect(screen.getByRole("switch")).toBeChecked();
	expect(preferences.get(alice)?.choice).toBe("granted");
	expect(sent).toHaveLength(0);
	fireEvent.click(screen.getByRole("switch"));
	await waitFor(() => expect(preferences.get(alice)?.choice).toBe("denied"));
	expect(sent).toHaveLength(0);
});

it("requires a page reload when the server returns a newer consent version", async () => {
	preferences.set(alice, { ...grant(), version: "new-consent-wording" });
	setSession(sessionFor(alice));
	render(view());
	await screen.findByRole("button", { name: "Reload page" });
	expect(screen.getByRole("alert")).toHaveTextContent("Yello was updated");
	expect(screen.getByRole("switch")).toBeDisabled();
	expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
	expect(sent).toHaveLength(0);
	expect(transport.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(0);
});

it("does not retry an outdated consent choice after refreshing a version conflict", async () => {
	setSession(sessionFor(alice));
	render(view());
	const control = await enabledAnalyticsSwitch();
	const originalTransport = transport.getMockImplementation()!;
	transport.mockImplementation(async (input, options) => {
		if (options?.method === "PUT")
			return Response.json({ error: "Reload the current analytics preference" }, { status: 409 });

		return originalTransport(input, options);
	});
	// The server deploys new wording while this tab still has its previous response.
	preferences.set(alice, { ...unknown(), version: "new-consent-wording" });
	fireEvent.click(control);
	await screen.findByRole("button", { name: "Try again" });
	fireEvent.click(screen.getByRole("button", { name: "Try again" }));
	await screen.findByRole("button", { name: "Reload page" });
	expect(screen.getByRole("switch")).toBeDisabled();
	expect(transport.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
	expect(sent).toHaveLength(0);
});
