import { type S2Basin, S2Error } from "@s2-dev/streamstore";
import { afterEach, expect, test, vi } from "vitest";

const sdk = vi.hoisted(() => ({ basin: vi.fn(() => ({})), constructed: vi.fn() }));

vi.mock("@s2-dev/streamstore", () => ({
	S2: class {
		constructor(options: unknown) {
			sdk.constructed(options);
		}
		basin = sdk.basin;
	},
	S2Error: class extends Error {},
}));

afterEach(() => vi.unstubAllEnvs());

test("S2 requests reuse one lazy SDK client and basin", async () => {
	vi.stubEnv("S2_ACCESS_TOKEN", "test-token");
	vi.stubEnv("S2_BASIN", "test-basin");
	const { getS2Basin } = await import("./s2");
	expect(sdk.constructed).not.toHaveBeenCalled();
	const first = getS2Basin();
	expect(getS2Basin()).toBe(first);
	expect(sdk.constructed).toHaveBeenCalledOnce();
	expect(sdk.basin).toHaveBeenCalledExactlyOnceWith("test-basin");
});

test("exact generation cleanup accepts missing storage but preserves provider failures", async () => {
	const { deleteS2Stream } = await import("./s2");
	const remove = vi.fn();
	const basin = { streams: { delete: remove } } as unknown as S2Basin;
	const name = "agents/agent/events/abandoned-generation";
	remove.mockRejectedValueOnce(Object.assign(new S2Error({ message: "Missing", status: 404 }), { status: 404 }));
	await expect(deleteS2Stream(name, basin)).resolves.toBeUndefined();
	expect(remove).toHaveBeenCalledWith({ stream: name }, { signal: expect.any(AbortSignal) });
	const failure = Object.assign(new S2Error({ message: "Unavailable", status: 503 }), { status: 503 });
	remove.mockRejectedValueOnce(failure);
	await expect(deleteS2Stream(name, basin)).rejects.toBe(failure);
});

test("exact generation cleanup carries server shutdown to the provider request", async () => {
	const { deleteS2Stream } = await import("./s2");
	const remove = vi.fn().mockResolvedValue(undefined);
	const basin = { streams: { delete: remove } } as unknown as S2Basin;
	const controller = new AbortController();
	await deleteS2Stream("agents/agent/events/abandoned-generation", basin, controller.signal);
	const options = remove.mock.calls[0][1] as { signal: AbortSignal };
	expect(options.signal.aborted).toBe(false);
	controller.abort();
	expect(options.signal.aborted).toBe(true);
});
