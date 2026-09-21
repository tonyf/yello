import { focusManager, onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AnalyticsPreference } from "@yellobook/server/analytics";
import { ANALYTICS_CONSENT_VERSION } from "@yellobook/server/analytics";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@/lib/auth-client";

const router = vi.hoisted(() => ({ pathname: "/dashboard/chats" }));

const notifications = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("sonner", () => ({ toast: notifications }));

vi.mock("@tanstack/react-router", () => ({
	useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => string }) =>
		select({ location: { pathname: router.pathname } }),
	Link: ({ children }: { children: ReactNode }) => <a href="/legal/privacy">{children}</a>,
}));

const transport = vi.fn<typeof fetch>();

vi.stubGlobal("fetch", transport);

const { authClient } = await import("@/lib/auth-client");

const { analyticsPreferenceKey } = await import("@/lib/analytics");

const { AnalyticsTracker } = await import("./analytics-tracker");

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

function view(settings = true) {
	return (
		<QueryClientProvider client={queryClient}>
			<AnalyticsTracker />
			<p>Product remains available</p>
			{settings && <PrivacySettings />}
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
	notifications.error.mockReset();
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
	vi.useRealTimers();
	focusManager.setFocused(undefined);
	onlineManager.setOnline(true);
});

it("disables the switch while the preference request is paused offline", async () => {
	setSession(sessionFor(alice));
	onlineManager.setOnline(false);
	render(view());
	await act(async () => {});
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
		await waitFor(() => expect(notifications.error).toHaveBeenCalled());
		expect(sent).toHaveLength(0);
		failLoad = false;
		preferences.set(alice, { ...grant(), available: false });
		await act(async () => queryClient.invalidateQueries({ queryKey: analyticsPreferenceKey(alice) }));
		await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
		expect(sent).toHaveLength(0);
	});

	it("keeps a failed withdrawal off locally and lets the user retry the same choice", async () => {
		preferences.set(alice, grant());
		setSession(sessionFor(alice));
		const rendered = render(view());
		await waitFor(() => expect(sent).toHaveLength(1));
		failSave = true;
		fireEvent.click(screen.getByRole("switch"));
		await waitFor(() => expect(notifications.error).toHaveBeenCalled());
		router.pathname = "/dashboard/activity";
		rendered.rerender(view());
		expect(sent).toHaveLength(1);
		expect(notifications.error).toHaveBeenCalledWith("Couldn’t save your analytics preference.");
		failSave = false;
		fireEvent.click(await enabledAnalyticsSwitch());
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

it("retains a failed withdrawal across a complete tracker remount", async () => {
	preferences.set(alice, grant());
	setSession(sessionFor(alice));
	render(view());
	await waitFor(() => expect(sent).toHaveLength(1));
	failSave = true;
	fireEvent.click(screen.getByRole("switch"));
	await act(async () => {});
	cleanup();
	queryClient.clear();
	queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	sent = [];
	render(view());
	await act(async () => {});
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	expect(preferences.get(alice)?.choice).toBe("granted");
	expect(screen.getByRole("switch")).toBeChecked();
	expect(sent).toHaveLength(0);
	failSave = false;
	fireEvent.click(await enabledAnalyticsSwitch());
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
	await act(async () => {});
	router.pathname = "/dashboard/activity";
	rendered.rerender(view());
	expect(sent).toHaveLength(1);
	expect(screen.getByRole("switch")).toBeChecked();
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
	await act(async () => {});
	expect(localStorage.getItem(marker)).toBe("pending");
	expect(sent).toHaveLength(0);
	cleanup();
	queryClient.clear();
	render(view());
	await act(async () => {});
	expect(sent).toHaveLength(0);
});

it("does not clear a newer refusal using an old denied preference in the cache", async () => {
	setSession(sessionFor(alice));
	queryClient.setQueryData(analyticsPreferenceKey(alice), { ...grant(), choice: "denied" });
	preferences.set(alice, grant());
	const marker = `yello:analytics-withdrawal:${alice}:newer-refusal`;
	localStorage.setItem(marker, "pending");
	render(view());
	await act(async () => {});
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	expect(localStorage.getItem(marker)).toBe("pending");
	expect(screen.getByRole("switch")).toBeChecked();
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
	await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
	expect(screen.getByRole("switch")).toBeChecked();
	expect(preferences.get(alice)?.choice).toBe("granted");
	expect(sent).toHaveLength(0);
	fireEvent.click(screen.getByRole("switch"));
	await waitFor(() => expect(preferences.get(alice)?.choice).toBe("denied"));
	expect(sent).toHaveLength(0);
});

it("saves the version returned by the API without requiring a page reload", async () => {
	preferences.set(alice, { ...unknown(), version: "current-api-version" });
	setSession(sessionFor(alice));
	render(view());
	fireEvent.click(await enabledAnalyticsSwitch());
	await waitFor(() => expect(preferences.get(alice)?.choice).toBe("granted"));
	const request = transport.mock.calls.find(([, options]) => options?.method === "PUT");
	expect(JSON.parse(String(request?.[1]?.body)).version).toBe("current-api-version");
	expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("refreshes state after a conflict and lets the switch retry", async () => {
	setSession(sessionFor(alice));
	render(view());
	const control = await enabledAnalyticsSwitch();
	const originalTransport = transport.getMockImplementation()!;
	let conflict = true;
	transport.mockImplementation(async (input, options) => {
		if (options?.method === "PUT" && conflict) return Response.json({ error: "Preference changed" }, { status: 409 });

		return originalTransport(input, options);
	});
	preferences.set(alice, { ...unknown(), version: "current-api-version" });
	fireEvent.click(control);
	await waitFor(() => expect(notifications.error).toHaveBeenCalled());
	await waitFor(() =>
		expect(queryClient.getQueryData<AnalyticsPreference>(analyticsPreferenceKey(alice))?.version).toBe(
			"current-api-version",
		),
	);
	expect(screen.getByRole("switch")).not.toBeChecked();
	conflict = false;
	fireEvent.click(await enabledAnalyticsSwitch());
	await waitFor(() => expect(preferences.get(alice)?.choice).toBe("granted"));
	expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

function preferenceReads() {
	return transport.mock.calls.filter(
		([url, options]) => String(url).includes("/analytics/preference") && options?.method !== "PUT",
	);
}

it("shares one preference read and does not poll or refetch on focus", async () => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	setSession(sessionFor(alice));
	const rendered = render(view());
	await enabledAnalyticsSwitch();
	expect(preferenceReads()).toHaveLength(1);
	await act(async () => {
		await vi.advanceTimersByTimeAsync(90_000);
		focusManager.setFocused(false);
		focusManager.setFocused(true);
	});
	router.pathname = "/dashboard/activity";
	rendered.rerender(view(false));
	await act(async () => {});
	expect(preferenceReads()).toHaveLength(1);
});

it("keeps background preference errors silent outside Privacy settings", async () => {
	setSession(sessionFor(alice));
	failLoad = true;
	render(view(false));
	await waitFor(() => expect(queryClient.getQueryState(analyticsPreferenceKey(alice))?.status).toBe("error"));
	expect(notifications.error).not.toHaveBeenCalled();
	expect(sent).toHaveLength(0);
});

it("refreshes changes made elsewhere when Privacy settings opens", async () => {
	preferences.set(alice, grant());
	setSession(sessionFor(alice));
	const rendered = render(view(false));
	await waitFor(() => expect(sent).toHaveLength(1));
	preferences.set(alice, { ...grant(), choice: "denied" });
	rendered.rerender(view());
	await waitFor(() => expect(screen.getByRole("switch")).not.toBeChecked());
	expect(preferenceReads()).toHaveLength(2);
	expect(queryClient.getQueryData<AnalyticsPreference>(analyticsPreferenceKey(alice))?.choice).toBe("denied");
});

it("keeps the switch disabled until the entry refresh supplies the current revision", async () => {
	setSession(sessionFor(alice));
	const rendered = render(view(false));
	await waitFor(() => expect(preferenceReads()).toHaveLength(1));
	const originalTransport = transport.getMockImplementation()!;
	let finishRefresh: (() => void) | undefined;
	transport.mockImplementation(async (input, options) => {
		if (String(input).includes("/analytics/preference") && options?.method !== "PUT")
			await new Promise<void>((resolve) => {
				finishRefresh = resolve;
			});

		return originalTransport(input, options);
	});
	preferences.set(alice, { ...unknown(), version: "new-version" });
	rendered.rerender(view());
	await waitFor(() => expect(finishRefresh).toBeDefined());
	expect(screen.getByRole("switch")).toBeDisabled();
	fireEvent.click(screen.getByRole("switch"));
	expect(transport.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(0);
	await act(async () => finishRefresh!());
	fireEvent.click(await enabledAnalyticsSwitch());
	await waitFor(() => expect(preferences.get(alice)?.choice).toBe("granted"));
	const request = transport.mock.calls.find(([, options]) => options?.method === "PUT");
	expect(JSON.parse(String(request?.[1]?.body)).version).toBe("new-version");
});

it("keeps a cached preference disabled while its entry refresh is paused offline", async () => {
	setSession(sessionFor(alice));
	queryClient.setQueryData(analyticsPreferenceKey(alice), { ...unknown(), version: "cached-version" });
	preferences.set(alice, { ...unknown(), version: "new-version" });
	onlineManager.setOnline(false);
	render(view());
	await waitFor(() => expect(queryClient.getQueryState(analyticsPreferenceKey(alice))?.fetchStatus).toBe("paused"));
	expect(screen.getByRole("switch")).toBeDisabled();
	fireEvent.click(screen.getByRole("switch"));
	expect(transport.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(0);
	await act(async () => onlineManager.setOnline(true));
	fireEvent.click(await enabledAnalyticsSwitch());
	await waitFor(() => expect(preferences.get(alice)?.choice).toBe("granted"));
	const request = transport.mock.calls.find(([, options]) => options?.method === "PUT");
	expect(JSON.parse(String(request?.[1]?.body)).version).toBe("new-version");
});

it("updates the shared cache from a save without refetching in the same tab", async () => {
	setSession(sessionFor(alice));
	render(view());
	fireEvent.click(await enabledAnalyticsSwitch());
	await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(preferenceReads()).toHaveLength(1);
});

it("finishes a save after settings unmounts and blocks capture while the save is pending", async () => {
	setSession(sessionFor(alice));
	const rendered = render(view());
	await enabledAnalyticsSwitch();
	const originalTransport = transport.getMockImplementation()!;
	let finishSave: (() => void) | undefined;
	transport.mockImplementation(async (input, options) => {
		if (options?.method === "PUT")
			await new Promise<void>((resolve) => {
				finishSave = resolve;
			});

		return originalTransport(input, options);
	});
	fireEvent.click(screen.getByRole("switch"));
	await waitFor(() => expect(finishSave).toBeDefined());
	expect(screen.getByLabelText("Saving analytics preference")).toBeInTheDocument();
	expect(screen.getByRole("switch")).toBeDisabled();
	router.pathname = "/dashboard/activity";
	rendered.rerender(view(false));
	expect(sent).toHaveLength(0);
	await act(async () => finishSave!());
	await waitFor(() => expect(sent).toHaveLength(1));
	expect(sent[0]).toMatchObject({ data: { page: "activity" } });
	expect(preferenceReads()).toHaveLength(1);
});

it("keeps the switch busy when settings remounts during an account save", async () => {
	setSession(sessionFor(alice));
	const rendered = render(view());
	await enabledAnalyticsSwitch();
	const originalTransport = transport.getMockImplementation()!;
	let finishSave: (() => void) | undefined;
	transport.mockImplementation(async (input, options) => {
		if (options?.method === "PUT")
			await new Promise<void>((resolve) => {
				finishSave = resolve;
			});

		return originalTransport(input, options);
	});
	fireEvent.click(screen.getByRole("switch"));
	await waitFor(() => expect(finishSave).toBeDefined());
	rendered.rerender(view(false));
	rendered.rerender(view());
	expect(screen.getByLabelText("Saving analytics preference")).toBeInTheDocument();
	expect(screen.getByRole("switch")).toBeDisabled();
	fireEvent.click(screen.getByRole("switch"));
	expect(transport.mock.calls.filter(([, options]) => options?.method === "PUT")).toHaveLength(1);
	await act(async () => finishSave!());
	await waitFor(() => expect(screen.getByRole("switch")).toBeChecked());
	await waitFor(() => expect(screen.getByRole("switch")).toBeEnabled());
	expect(notifications.error).not.toHaveBeenCalled();
});

it("keeps a pending or failed withdrawal off after leaving settings without a global toast", async () => {
	preferences.set(alice, grant());
	setSession(sessionFor(alice));
	const rendered = render(view());
	await waitFor(() => expect(sent).toHaveLength(1));
	const originalTransport = transport.getMockImplementation()!;
	let finishSave: (() => void) | undefined;
	transport.mockImplementation(async (input, options) => {
		if (options?.method === "PUT") {
			await new Promise<void>((resolve) => {
				finishSave = resolve;
			});

			return Response.json({ error: "Unavailable" }, { status: 503 });
		}

		return originalTransport(input, options);
	});
	fireEvent.click(screen.getByRole("switch"));
	await waitFor(() => expect(finishSave).toBeDefined());
	router.pathname = "/dashboard/activity";
	rendered.rerender(view(false));
	expect(sent).toHaveLength(1);
	await act(async () => finishSave!());
	await waitFor(() => expect(queryClient.isMutating()).toBe(0));
	router.pathname = "/dashboard/agents";
	rendered.rerender(view(false));
	await act(async () => {});
	expect(sent).toHaveLength(1);
	expect(notifications.error).not.toHaveBeenCalled();
});
