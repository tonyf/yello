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
