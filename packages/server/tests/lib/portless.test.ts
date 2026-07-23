import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

const mockedExecFileSync = vi.mocked(execFileSync);

/** Fresh module instance per test — the `portless get` cache is module-level. */
async function loadResolvePortlessUrl() {
	vi.resetModules();
	const { resolvePortlessUrl } = await import("@server/lib/platform/portless");
	return resolvePortlessUrl;
}

describe("resolvePortlessUrl", () => {
	let stateDir: string;

	beforeEach(() => {
		stateDir = mkdtempSync(join(tmpdir(), "portless-test-"));
		vi.stubEnv("PORTLESS_STATE_DIR", stateDir);
		vi.stubEnv("NODE_ENV", "development");
		mockedExecFileSync.mockReset();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(stateDir, { recursive: true, force: true });
	});

	function writeRoutes(routes: Array<{ hostname: string; port: number }>) {
		writeFileSync(join(stateDir, "routes.json"), JSON.stringify(routes));
	}

	it("resolves the worktree-prefixed hostname reported by portless get", async () => {
		writeRoutes([{ hostname: "my-branch.postgres.yello.dev.localhost", port: 5433 }]);
		mockedExecFileSync.mockReturnValue("https://my-branch.postgres.yello.dev.localhost\n");

		const resolvePortlessUrl = await loadResolvePortlessUrl();
		const resolved = resolvePortlessUrl("postgres://yello:yello@postgres.yello.dev.localhost:5432/yello");

		expect(resolved).toBe("postgres://yello:yello@127.0.0.1:5433/yello");
		expect(mockedExecFileSync).toHaveBeenCalledWith(
			"portless",
			["get", "postgres.yello.dev"],
			expect.objectContaining({ encoding: "utf-8" }),
		);
	});

	it("prefers the effective hostname's route over an exact match", async () => {
		writeRoutes([
			{ hostname: "postgres.yello.dev.localhost", port: 5433 },
			{ hostname: "my-branch.postgres.yello.dev.localhost", port: 5533 },
		]);
		mockedExecFileSync.mockReturnValue("https://my-branch.postgres.yello.dev.localhost\n");

		const resolvePortlessUrl = await loadResolvePortlessUrl();
		const resolved = resolvePortlessUrl("postgres://yello:yello@postgres.yello.dev.localhost:5432/yello");

		expect(resolved).toBe("postgres://yello:yello@127.0.0.1:5533/yello");
	});

	it("falls back to an exact hostname match when portless get is unavailable", async () => {
		writeRoutes([{ hostname: "postgres.yello.dev.localhost", port: 5433 }]);
		mockedExecFileSync.mockImplementation(() => {
			throw new Error("portless unavailable");
		});

		const resolvePortlessUrl = await loadResolvePortlessUrl();
		const resolved = resolvePortlessUrl("postgres://yello:yello@postgres.yello.dev.localhost:5432/yello");

		expect(resolved).toBe("postgres://yello:yello@127.0.0.1:5433/yello");
	});

	it("does not shell out to portless outside local dev", async () => {
		vi.stubEnv("NODE_ENV", "production");
		writeRoutes([{ hostname: "postgres.yello.dev.localhost", port: 5433 }]);

		const resolvePortlessUrl = await loadResolvePortlessUrl();
		resolvePortlessUrl("postgres://yello:yello@postgres.yello.dev.localhost:5432/yello");

		expect(mockedExecFileSync).not.toHaveBeenCalled();
	});

	it("returns the raw URL when no route matches", async () => {
		writeRoutes([]);
		mockedExecFileSync.mockReturnValue("https://my-branch.postgres.yello.dev.localhost\n");

		const resolvePortlessUrl = await loadResolvePortlessUrl();
		const rawUrl = "postgres://yello:yello@postgres.yello.dev.localhost:5432/yello";

		expect(resolvePortlessUrl(rawUrl)).toBe(rawUrl);
	});

	it("returns non-URL strings unchanged", async () => {
		const resolvePortlessUrl = await loadResolvePortlessUrl();

		expect(resolvePortlessUrl("not a url")).toBe("not a url");
		expect(mockedExecFileSync).not.toHaveBeenCalled();
	});
});
