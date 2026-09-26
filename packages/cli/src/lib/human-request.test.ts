import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { humanRequest } from "@/lib/human-agent-bootstrap";
import { FileHumanCredentialStorage } from "@/lib/human-auth-storage";

const serverUrl = "https://yello.test";

const realFetch = globalThis.fetch;

const configDir = mkdtempSync(join(tmpdir(), "yello-human-request-"));

afterEach(() => {
	globalThis.fetch = realFetch;
	delete process.env.YELLO_CONFIG_DIR;
});

process.on("exit", () => rmSync(configDir, { recursive: true, force: true }));

function signedIn() {
	process.env.YELLO_CONFIG_DIR = configDir;
	new FileHumanCredentialStorage(join(configDir, "state.json")).set(serverUrl, {
		accessToken: "human-token",
		tokenType: "Bearer",
		expiresAt: "2099-01-01T00:00:00.000Z",
	});
}

function respond(body: BodyInit | null, init?: ResponseInit) {
	globalThis.fetch = Object.assign(async () => new Response(body, init), { preconnect: realFetch.preconnect });
}

describe("humanRequest", () => {
	test("reports a body that stalls past the deadline as request_timeout", async () => {
		signedIn();
		respond(
			new ReadableStream({
				pull: (controller) => controller.error(new DOMException("The operation timed out.", "TimeoutError")),
			}),
			{ status: 200, headers: { "content-type": "application/json" } },
		);

		await expect(humanRequest(serverUrl, "/api/api-keys")).rejects.toMatchObject({ code: "request_timeout" });
	});

	test("reports an error body that stalls past the deadline as request_timeout", async () => {
		signedIn();
		respond(
			new ReadableStream({
				pull: (controller) => controller.error(new DOMException("The operation timed out.", "TimeoutError")),
			}),
			{ status: 500, headers: { "content-type": "application/json" } },
		);

		await expect(humanRequest(serverUrl, "/api/api-keys")).rejects.toMatchObject({ code: "request_timeout" });
	});

	test("still reports a readable error body as the server's error", async () => {
		signedIn();
		respond(JSON.stringify({ error: "organization_not_found", message: "You are not a member" }), {
			status: 404,
			headers: { "content-type": "application/json" },
		});

		await expect(humanRequest(serverUrl, "/api/api-keys", "POST", {})).rejects.toMatchObject({
			code: "organization_not_found",
			message: "You are not a member",
			status: 404,
		});
	});

	test("returns the buffered body, including empty 204 responses", async () => {
		signedIn();
		respond(JSON.stringify({ keys: [] }), { status: 200, headers: { "content-type": "application/json" } });
		expect(await (await humanRequest(serverUrl, "/api/api-keys")).json()).toEqual({ keys: [] });

		respond(null, { status: 204 });
		expect((await humanRequest(serverUrl, "/api/api-keys/x", "DELETE")).status).toBe(204);
	});
});
