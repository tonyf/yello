import type { GenericEndpointContext } from "better-auth";
import { APIError } from "better-auth/api";
import { describe, expect, test } from "vitest";
import {
	DEVICE_SESSION_ALLOWED_PATHS,
	denyDeviceSessionOutsideAllowlist,
	stampDeviceSessionClientId,
} from "../../src/features/auth/device-sessions";

/** Every auth endpoint the CLI/TUI calls; the guard confines device sessions to these. */
const CLI_AUTH_PATHS = [
	"/agent/approve-capability",
	"/agent/register",
	"/agent/session",
	"/agent/status",
	"/device/code",
	"/device/token",
	"/get-session",
	"/organization/create",
	"/organization/invite-member",
	"/organization/list",
	"/organization/list-members",
	"/organization/list-teams",
	"/organization/remove-member",
	"/organization/set-active",
	"/sign-out",
];

type DenyContext = {
	path: string;
	headers?: Headers;
	context: {
		session?: unknown;
		internalAdapter?: { findSession: (token: string) => Promise<unknown> };
	};
};

function denyCtx(ctx: DenyContext): GenericEndpointContext {
	return ctx as unknown as GenericEndpointContext;
}

const throwingAdapter = {
	findSession: async () => {
		throw new Error("session store must not be touched");
	},
};

describe("DEVICE_SESSION_ALLOWED_PATHS", () => {
	test("allowlists exactly the endpoints the CLI calls", () => {
		expect([...DEVICE_SESSION_ALLOWED_PATHS].sort()).toEqual(CLI_AUTH_PATHS);
	});

	test("keeps device approval browser-only", () => {
		expect(DEVICE_SESSION_ALLOWED_PATHS.has("/device/approve")).toBe(false);
		expect(DEVICE_SESSION_ALLOWED_PATHS.has("/device/deny")).toBe(false);
	});
});

describe("stampDeviceSessionClientId", () => {
	test("stamps the client id on device token sessions", async () => {
		const context = { path: "/device/token", body: { client_id: "yello-tui" } } as GenericEndpointContext;
		await expect(stampDeviceSessionClientId({}, context)).resolves.toEqual({ data: { clientId: "yello-tui" } });
	});

	test("ignores other endpoints, missing context, and non-string client ids", async () => {
		await expect(
			stampDeviceSessionClientId({}, { path: "/sign-in/email", body: { client_id: "x" } } as GenericEndpointContext),
		).resolves.toBeUndefined();
		await expect(stampDeviceSessionClientId({}, null)).resolves.toBeUndefined();
		await expect(
			stampDeviceSessionClientId({}, { path: "/device/token", body: {} } as GenericEndpointContext),
		).resolves.toBeUndefined();
		await expect(
			stampDeviceSessionClientId({}, { path: "/device/token", body: { client_id: 7 } } as GenericEndpointContext),
		).resolves.toBeUndefined();
	});
});

describe("denyDeviceSessionOutsideAllowlist", () => {
	test("returns without resolving the session on allowlisted paths", async () => {
		const ctx = denyCtx({
			path: "/organization/list",
			headers: new Headers({ authorization: "Bearer some-token" }),
			context: { session: undefined, internalAdapter: throwingAdapter },
		});
		await expect(denyDeviceSessionOutsideAllowlist(ctx)).resolves.toBeUndefined();
	});

	test.each([
		"/update-user",
		"/device/approve",
		"/admin/list-users",
		"/api-key/create",
	])("denies a cookie-resolved device session on %s", async (path) => {
		const ctx = denyCtx({
			path,
			context: {
				session: { session: { clientId: "yello-tui" }, user: { id: "user-1" } },
				internalAdapter: throwingAdapter,
			},
		});
		await expect(denyDeviceSessionOutsideAllowlist(ctx)).rejects.toBeInstanceOf(APIError);
	});

	test("denies a bearer-resolved device session despite hook ordering", async () => {
		const ctx = denyCtx({
			path: "/update-user",
			headers: new Headers({ authorization: "Bearer raw-session-token" }),
			context: {
				internalAdapter: {
					findSession: async (token: string) =>
						token === "raw-session-token" ? { session: { clientId: "yello-tui" }, user: { id: "user-1" } } : null,
				},
			},
		});
		await expect(denyDeviceSessionOutsideAllowlist(ctx)).rejects.toBeInstanceOf(APIError);
	});

	test("passes browser sessions, unknown tokens, and unauthenticated requests", async () => {
		await expect(
			denyDeviceSessionOutsideAllowlist(
				denyCtx({
					path: "/update-user",
					context: {
						session: { session: { clientId: null }, user: { id: "user-1" } },
						internalAdapter: throwingAdapter,
					},
				}),
			),
		).resolves.toBeUndefined();

		await expect(
			denyDeviceSessionOutsideAllowlist(
				denyCtx({
					path: "/update-user",
					headers: new Headers({ authorization: "Bearer unknown" }),
					context: { internalAdapter: { findSession: async () => null } },
				}),
			),
		).resolves.toBeUndefined();

		await expect(
			denyDeviceSessionOutsideAllowlist(denyCtx({ path: "/update-user", context: {} })),
		).resolves.toBeUndefined();
	});
});
