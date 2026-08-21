import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommand } from "../test-support";
import useCommand from "./use";

const originalFetch = globalThis.fetch;
const originalConfigDir = process.env.YELLO_CONFIG_DIR;
const temporaryConfigDirs: string[] = [];

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalConfigDir === undefined) delete process.env.YELLO_CONFIG_DIR;
	else process.env.YELLO_CONFIG_DIR = originalConfigDir;
	for (const dir of temporaryConfigDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function useHumanSessionEnv() {
	const configDir = mkdtempSync(join(tmpdir(), "yello-cli-orgs-use-"));
	temporaryConfigDirs.push(configDir);
	process.env.YELLO_CONFIG_DIR = configDir;
	writeFileSync(
		join(configDir, "session.json"),
		JSON.stringify({
			version: 1,
			token: "human-token",
			createdAt: "2026-08-20T00:00:00.000Z",
			updatedAt: "2026-08-20T00:00:00.000Z",
		}),
	);
}

function jsonResponse(body: unknown) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
}

const session = {
	user: { id: "user-1", name: "Owner", email: "owner@example.com", role: "user", username: "owner", image: null },
	session: { id: "session-1", token: "human-token", activeOrganizationId: null },
};

describe("orgs use", () => {
	test("resolves the slug to its organization id before set-active", async () => {
		useHumanSessionEnv();
		const setActiveBodies: unknown[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			if (url.pathname === "/api/auth/get-session") return jsonResponse(session);
			if (url.pathname === "/api/auth/organization/list") {
				return jsonResponse([{ id: "org-1", name: "Acme", slug: "acme" }]);
			}
			if (url.pathname === "/api/auth/organization/list-members") {
				return jsonResponse({ members: [{ userId: "user-1", role: "admin" }] });
			}
			if (url.pathname === "/api/auth/organization/list-teams") return jsonResponse([]);
			if (url.pathname === "/api/auth/organization/set-active") {
				setActiveBodies.push(JSON.parse(String(init?.body)));
				return jsonResponse({ id: "org-1", name: "Acme", slug: "acme" });
			}
			throw new Error(`Unexpected request: ${url.pathname}`);
		}) as typeof fetch;

		await runCommand(useCommand, ["acme"]);

		expect(setActiveBodies).toEqual([{ organizationId: "org-1" }]);
	});

	test("--personal unsets the active organization without a scope fetch", async () => {
		useHumanSessionEnv();
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
			if (url.pathname === "/api/auth/get-session") return jsonResponse(session);
			if (url.pathname === "/api/auth/organization/set-active") {
				expect(JSON.parse(String(init?.body))).toEqual({ organizationId: null });
				return jsonResponse(null);
			}
			throw new Error(`Unexpected request: ${url.pathname}`);
		}) as typeof fetch;

		await runCommand(useCommand, ["--personal"]);

		expect(paths).toEqual(["GET /api/auth/get-session", "POST /api/auth/organization/set-active"]);
	});

	test("rejects slugs outside the caller's scopes without calling set-active", async () => {
		useHumanSessionEnv();
		const paths: string[] = [];
		globalThis.fetch = (async (input, init) => {
			const url = new URL(String(input));
			paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
			if (url.pathname === "/api/auth/get-session") return jsonResponse(session);
			if (url.pathname === "/api/auth/organization/list") return jsonResponse([]);
			throw new Error(`Unexpected request: ${url.pathname}`);
		}) as typeof fetch;

		await expect(runCommand(useCommand, ["other"])).rejects.toThrow('Organization "other" is not in your scopes.');
		expect(paths).not.toContain("POST /api/auth/organization/set-active");
	});

	test("rejects a slug combined with --personal before any request", async () => {
		useHumanSessionEnv();
		globalThis.fetch = (async (input): Promise<Response> => {
			throw new Error(`No request should be made: ${String(input)}`);
		}) as typeof fetch;

		await expect(runCommand(useCommand, ["acme", "--personal"])).rejects.toThrow(
			"Pass an organization slug or --personal, not both.",
		);
	});
});
