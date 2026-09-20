import { createPiiReport } from "@yellobook/privacy/detect";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { browserPii } from "./client";
import { viewerPii } from "./viewer";

type Session = { user: { id: string }; session: { id: string } };

const auth = vi.hoisted(() => ({
	data: null as Session | null,
	listeners: new Set<(state: { data: Session | null }) => void>(),
	getSession: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({
	authClient: {
		getSession: auth.getSession,
		$store: {
			atoms: {
				session: {
					get: () => ({ data: auth.data }),
					subscribe: (listener: (state: { data: Session | null }) => void) => {
						auth.listeners.add(listener);
						listener({ data: auth.data });

						return () => auth.listeners.delete(listener);
					},
				},
			},
		},
	},
}));

beforeEach(() => {
	auth.data = { user: { id: "alice" }, session: { id: "session-a" } };
	auth.getSession.mockResolvedValue({ data: auth.data });
	vi.spyOn(browserPii, "detect").mockImplementation((content) => createPiiReport(content, []));
});

afterEach(() => {
	expect(auth.listeners.size).toBe(0);
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

test("returns a report only after verifying the original viewer's live session", async () => {
	const report = await viewerPii.detect("candidate", "alice");
	expect(report.spans).toEqual([]);
	expect(auth.getSession).toHaveBeenCalledWith({
		query: { disableCookieCache: true },
		fetchOptions: { signal: expect.any(AbortSignal) },
	});
});

test("rejects a stale viewer before starting model work", async () => {
	await expect(viewerPii.detect("candidate", "bob")).rejects.toThrow("session changed");
	expect(browserPii.detect).not.toHaveBeenCalled();
	expect(auth.getSession).not.toHaveBeenCalled();
});

test.each([
	{ user: { id: "bob" }, session: { id: "session-b" } },
	{ user: { id: "alice" }, session: { id: "new-session" } },
	null,
])("rejects cross-tab cookie replacement even while local session state is stale: %j", async (data) => {
	auth.getSession.mockResolvedValue({ data });
	await expect(viewerPii.detect("candidate", "alice")).rejects.toThrow("session changed");
});

test("signing out during model work aborts detection and prevents continuation", async () => {
	const detected = Promise.withResolvers<void>();
	let signal: AbortSignal | undefined;
	vi.mocked(browserPii.detect).mockImplementation(async (content, supplied) => {
		signal = supplied;
		await detected.promise;

		return createPiiReport(content, []);
	});
	const pending = viewerPii.detect("private candidate", "alice");
	const rejected = expect(pending).rejects.toThrow("session changed");
	auth.data = null;

	for (const listener of auth.listeners) listener({ data: null });
	expect(signal?.aborted).toBe(true);
	detected.resolve();
	await rejected;
	expect(auth.getSession).not.toHaveBeenCalled();
});
