import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	db: { kind: "test-db" },
	drizzleAdapter: vi.fn(() => ({ kind: "test-adapter" })),
	betterAuth: vi.fn((options: unknown) => options),
}));

vi.mock("@better-auth/drizzle-adapter/relations-v2", () => ({
	drizzleAdapter: mocks.drizzleAdapter,
}));

vi.mock("@server/db", () => ({ db: mocks.db }));
vi.mock("@server/protocol/username", () => ({ usernamePluginOptions: {} }));
vi.mock("@server/features/billing", () => ({ autumn: { check: vi.fn() } }));
vi.mock("@server/infra/email", () => ({
	sendChangeEmailConfirmationEmail: vi.fn(),
	sendDeleteAccountVerificationEmail: vi.fn(),
	sendEmail: vi.fn(),
	sendOrganizationInvitationEmail: vi.fn(),
	sendPasswordChangedEmail: vi.fn(),
	sendResetPasswordEmail: vi.fn(),
	sendVerificationEmail: vi.fn(),
}));
vi.mock("@server/infra/portless", () => ({ getWebUrl: () => "http://localhost:3000" }));
vi.mock("autumn-js/better-auth", () => ({ autumn: vi.fn(() => ({ id: "autumn" })) }));
vi.mock("better-auth", () => ({ betterAuth: mocks.betterAuth }));
vi.mock("better-auth/api", async (importOriginal) => {
	const original = await importOriginal<typeof import("better-auth/api")>();
	return { ...original, createAuthMiddleware: vi.fn((handler) => handler) };
});
vi.mock("better-auth/plugins", () => ({
	admin: vi.fn(() => ({ id: "admin" })),
	bearer: vi.fn(() => ({ id: "bearer" })),
	openAPI: vi.fn(() => ({ id: "open-api" })),
	organization: vi.fn(() => ({ id: "organization" })),
	username: vi.fn(() => ({ id: "username" })),
}));
vi.mock("better-auth/plugins/device-authorization", () => ({
	deviceAuthorization: vi.fn(() => ({ id: "device-authorization" })),
}));
vi.mock("./agents", () => ({ agentAuthPlugin: [] }));
vi.mock("./avatar", () => ({
	avatarPlugin: vi.fn(() => ({ id: "avatar" })),
	captureDeletedUserAvatars: vi.fn(),
	cleanupDeletedUserAvatars: vi.fn(),
}));

describe("Better Auth database adapter", () => {
	it("passes the complete server schema to the relations-v2 Drizzle adapter", async () => {
		const schema = await import("@server/db/schema");

		await import("./auth");

		expect(mocks.drizzleAdapter).toHaveBeenCalledOnce();
		expect(mocks.drizzleAdapter).toHaveBeenCalledWith(mocks.db, {
			provider: "pg",
			schema,
		});
	});

	it("generates UUIDs without rejecting Agent Auth thumbprint ID updates", async () => {
		await import("./auth");
		const { initGetIdField } = await import("@better-auth/core/db/adapter");

		const options = mocks.betterAuth.mock.calls[0]?.[0] as {
			advanced?: { database?: { generateId?: unknown } };
		};
		const generateId = options.advanced?.database?.generateId;
		expect(generateId).toBeTypeOf("function");
		if (typeof generateId !== "function") {
			throw new TypeError("Better Auth generateId must be a function");
		}
		expect(generateId({ model: "user" })).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
		);

		const hostIdField = initGetIdField({
			schema: { agentHost: { modelName: "agentHost", fields: {} } },
			options: options as never,
			supportsUUIDs: true,
		})({ customModelName: "agentHost", forceAllowId: true });
		const thumbprint = "u7HlG-gV0x5D64uJX1BLhAmTjUq8omGqFSmCxT24CzE";

		expect(hostIdField.transform.input(thumbprint)).toBe(thumbprint);
	});

	it("enables bearer sessions and accepts only the first-party CLI device client", async () => {
		const { bearer } = await import("better-auth/plugins");
		const { deviceAuthorization } = await import("better-auth/plugins/device-authorization");
		await import("./auth");

		expect(bearer).toHaveBeenCalledOnce();
		expect(deviceAuthorization).toHaveBeenCalledOnce();
		const options = vi.mocked(deviceAuthorization).mock.calls[0]?.[0] as {
			validateClient?: (clientId: string) => boolean | Promise<boolean>;
		};
		expect(await options.validateClient?.("yello-cli")).toBe(true);
		expect(await options.validateClient?.("unknown-client")).toBe(false);
	});

	it("requires a username when a user signs up", async () => {
		await import("./auth");

		const options = mocks.betterAuth.mock.calls[0]?.[0] as {
			hooks?: { before?: (context: { path: string; body: Record<string, unknown> }) => Promise<void> };
		};
		const beforeRequest = options.hooks?.before;
		expect(beforeRequest).toBeTypeOf("function");
		if (!beforeRequest) throw new TypeError("Better Auth before hook must be a function");

		for (const username of [undefined, null, ""]) {
			await expect(beforeRequest({ path: "/sign-up/email", body: { username } })).rejects.toMatchObject({
				status: "BAD_REQUEST",
				body: { message: "Username is required" },
			});
		}
		await expect(
			beforeRequest({ path: "/sign-up/email", body: { username: "researcher" } }),
		).resolves.toBeUndefined();
		await expect(beforeRequest({ path: "/update-user", body: {} })).resolves.toBeUndefined();
	});
});
