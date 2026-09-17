import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { usePermissionEvents } from "./permission-events";
import { isPermissionAccessError, useChatGrants, useChatPermissionRequests, useChatPolicy } from "./queries";

class Source extends EventTarget {
	static instances: Source[] = [];
	close = vi.fn();
	constructor(
		readonly url: string,
		readonly options: EventSourceInit,
	) {
		super();
		Source.instances.push(this);
	}
	emit(type: string, data = "{}") {
		this.dispatchEvent(new MessageEvent(type, { data }));
	}
}

const fetchMock = vi.fn<typeof fetch>();

let version = 1;

function response(input: RequestInfo | URL, status = 200) {
	const body = String(input).includes("/policies/")
		? { policy: { topics: [String(version)] } }
		: { data: [{ id: String(version) }] };

	return Response.json(body, { status });
}

beforeEach(() => {
	vi.useFakeTimers();
	version = 1;
	Source.instances = [];
	vi.stubGlobal("EventSource", Source);
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockReset().mockImplementation(async (input) => response(input));
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

async function advance(ms = 101) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

async function mount() {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });

	function wrapper({ children }: { children: ReactNode }) {
		return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
	}

	const hook = renderHook(
		({ chatId, enabled }) => {
			const policy = useChatPolicy(chatId, "sender", enabled);
			const requests = useChatPermissionRequests(chatId);
			const grants = useChatGrants(chatId);
			usePermissionEvents(chatId, enabled && !isPermissionAccessError(grants.error));

			return { policy: policy.data, requests: requests.data, grants: grants.data, error: grants.error };
		},
		{ wrapper, initialProps: { chatId: "chat", enabled: true } },
	);

	await advance(1);

	return { ...hook, qc };
}

test("ready repairs all permission caches and duplicate hints refresh only the affected resource", async () => {
	const hook = await mount();
	expect(fetchMock).toHaveBeenCalledTimes(3);
	const source = Source.instances[0];
	expect(source.url).toContain("/api/chats/chat/permission-events");
	expect(source.options).toEqual({ withCredentials: true });
	version = 2;
	source.emit("ready");
	await advance();
	expect(fetchMock).toHaveBeenCalledTimes(6);
	expect(hook.result.current.requests?.[0].id).toBe("2");
	version = 3;

	for (let i = 0; i < 100; i++) source.emit("sharing_changed", '{"kinds":["grants"]}');
	await advance();
	expect(fetchMock).toHaveBeenCalledTimes(7);
	expect(hook.result.current.grants?.[0].id).toBe("3");
	expect(hook.result.current.requests?.[0].id).toBe("2");
	hook.unmount();
	expect(source.close).toHaveBeenCalledOnce();
});

test("disconnect, reconnect, and malformed hints repair missed changes through REST", async () => {
	const hook = await mount();
	const source = Source.instances[0];

	for (const type of ["error", "ready", "sharing_changed"]) {
		version++;
		source.emit(type, "invalid");
		await advance();
		expect(hook.result.current.grants?.[0].id).toBe(String(version));
		expect(hook.result.current.requests?.[0].id).toBe(String(version));
	}

	expect(fetchMock).toHaveBeenCalledTimes(12);
});

test.each([200, 404])(
	"hints supersede stale reads (%i) and bursts queue one follow-up without starving it",
	async (oldStatus) => {
		const hook = await mount();
		const source = Source.instances[0];
		hook.qc.setQueryData(["chats", "list"], [{ id: "chat" }]);
		let finishOld!: (response: Response) => void;
		let oldSignal: AbortSignal | null | undefined;
		fetchMock.mockImplementationOnce((_input, init) => {
			oldSignal = init?.signal;

			return new Promise((resolve) => {
				finishOld = resolve;
			});
		});
		void hook.qc.refetchQueries({ queryKey: ["chats", "grants", "chat"] });
		await advance(1);
		let finishRefresh!: (response: Response) => void;
		let refreshSignal: AbortSignal | null | undefined;
		fetchMock.mockImplementationOnce((_input, init) => {
			refreshSignal = init?.signal;

			return new Promise((resolve) => {
				finishRefresh = resolve;
			});
		});
		source.emit("sharing_changed", '{"kinds":["grants"]}');
		await advance();
		expect(oldSignal?.aborted).toBe(true);

		for (let i = 0; i < 10; i++) {
			source.emit("sharing_changed", '{"kinds":["grants"]}');
			await advance();
		}

		expect(refreshSignal?.aborted).toBe(false);
		expect(fetchMock).toHaveBeenCalledTimes(5);
		version = 3;
		await act(async () => {
			finishRefresh(Response.json({ data: [{ id: "2" }] }));
			finishOld(Response.json({ data: [{ id: "stale" }] }, { status: oldStatus }));
		});
		await advance();
		expect(fetchMock).toHaveBeenCalledTimes(6);
		expect(hook.result.current.grants?.[0].id).toBe("3");
		expect(hook.qc.getQueryData(["chats", "list"])).toEqual([{ id: "chat" }]);
	},
);

test.each([401, 403, 404])(
	"chat access denial %i closes the stream and stops automatic sharing retries",
	async (status) => {
		const hook = await mount();
		fetchMock.mockImplementation(async (input) =>
			response(input, String(input).includes("/policies/") ? 200 : status),
		);
		Source.instances[0].emit("sharing_changed", '{"kinds":["grants"]}');
		await advance();
		expect(hook.result.current.error).toMatchObject({ status });
		expect(Source.instances[0].close).toHaveBeenCalledOnce();
		await advance(60_000);
		const sharingCalls = () => fetchMock.mock.calls.filter(([input]) => !String(input).includes("/policies/")).length;
		const calls = sharingCalls();
		await advance(120_000);
		expect(sharingCalls()).toBe(calls);
		expect(Source.instances).toHaveLength(1);
	},
);

test("a silent or unsupported stream retains the slow repair poll", async () => {
	vi.stubGlobal("EventSource", undefined);
	const hook = await mount();
	version = 2;
	await advance(60_000);
	expect(hook.result.current.requests?.[0].id).toBe("2");
	expect(fetchMock).toHaveBeenCalledTimes(6);
	expect(Source.instances).toHaveLength(0);
});

test("changing chats or disabling the hook closes the old subscription and cancels queued work", async () => {
	const hook = await mount();
	const first = Source.instances[0];
	first.emit("sharing_changed", '{"kinds":["requests"]}');
	hook.rerender({ chatId: "other", enabled: true });
	await advance();
	expect(first.close).toHaveBeenCalledOnce();
	expect(fetchMock).toHaveBeenCalledTimes(6);
	expect(Source.instances[1].url).toContain("/chats/other/permission-events");
	hook.rerender({ chatId: "other", enabled: false });
	expect(Source.instances[1].close).toHaveBeenCalledOnce();
});

test("outbound hints refresh saved rules and private history while keeping drafts", async () => {
	const { qc } = await mount();
	const saved = ["outbound-rules", "chat", "sender", "viewer"];
	const history = ["outbound-rejections", "chat", "sender", "viewer"];
	const draft = ["outbound-rule-draft", "chat", "sender", "viewer"];
	qc.setQueryData(saved, { revision: 1 });
	qc.setQueryData(history, { pages: [] });
	qc.setQueryData(draft, { title: "Local draft" });
	Source.instances[0].emit("sharing_changed", '{"kinds":["outbound_rules","outbound_rejections"]}');
	await advance();
	expect(qc.getQueryState(saved)?.isInvalidated).toBe(true);
	expect(qc.getQueryState(history)?.isInvalidated).toBe(true);
	expect(qc.getQueryState(draft)?.isInvalidated).toBe(false);
	expect(qc.getQueryData(draft)).toEqual({ title: "Local draft" });
});
