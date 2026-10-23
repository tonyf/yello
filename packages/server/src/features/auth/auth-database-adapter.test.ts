import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	db: { kind: "test-db" },
	drizzleAdapter: vi.fn(() => ({ kind: "test-adapter" })),
	betterAuth: vi.fn((options: unknown) => options),
	organizationCreationAccess: vi.fn(),
}));

vi.mock("@better-auth/drizzle-adapter/relations-v2", () => ({
	drizzleAdapter: mocks.drizzleAdapter,
}));

vi.mock("@server/db", () => ({ db: mocks.db }));

vi.mock("@server/protocol/username", async (importOriginal) => ({
	...(await importOriginal<typeof import("@server/protocol/username")>()),
	usernamePluginOptions: {},
}));

vi.mock("@server/features/billing", () => ({ autumn: { check: vi.fn() } }));

vi.mock("@server/features/organization-billing", () => ({
	organizationCreationAccess: mocks.organizationCreationAccess,
}));

vi.mock("@server/infra/email", () => ({
	sendChangeEmailConfirmationEmail: vi.fn(),
	sendDeleteAccountVerificationEmail: vi.fn(),
	sendEmail: vi.fn(),
	sendExistingAccountEmail: vi.fn(),
	sendMagicLinkEmail: vi.fn(),
	sendOrganizationInvitationEmail: vi.fn(),
	sendPasswordChangedEmail: vi.fn(),
	sendResetPasswordEmail: vi.fn(),
	sendVerificationEmail: vi.fn(),
}));

vi.mock("@server/infra/portless", () => ({ getWebUrl: () => "http://localhost:3000" }));

vi.mock("autumn-js/better-auth", () => ({ autumn: vi.fn(() => ({ id: "autumn", endpoints: {} })) }));

vi.mock("better-auth", () => ({ betterAuth: mocks.betterAuth }));

vi.mock("better-auth/plugins", () => ({
	admin: vi.fn(() => ({ id: "admin" })),
	bearer: vi.fn(() => ({ id: "bearer" })),
	magicLink: vi.fn(() => ({ id: "magic-link" })),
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
	it.each([true, false])("uses shared personal organization access when allowed is %s", async (allowed) => {
		const { organization } = await import("better-auth/plugins");
		await import("./auth");
		mocks.organizationCreationAccess.mockResolvedValue({
			configured: true,
			available: allowed,
			allowed,
			requiredPlanId: "org",
		});

		const options = vi.mocked(organization).mock.calls[0]?.[0] as {
			allowUserToCreateOrganization: (user: { id: string; name: string; email: string }) => Promise<boolean>;
		};

		const user = { id: "personal-owner", name: "Owner", email: "owner@example.test" };
		expect(await options.allowUserToCreateOrganization(user)).toBe(allowed);
		expect(mocks.organizationCreationAccess).toHaveBeenLastCalledWith(user);
	});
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

	it("allows credential-only accounts before profile onboarding", async () => {
		await import("./auth");

		const options = mocks.betterAuth.mock.calls[0]?.[0] as {
			databaseHooks?: { user?: { create?: { before?: (user: { id: string }, context: null) => Promise<unknown> } } };
			emailAndPassword?: { requireEmailVerification?: boolean };
		};

		await expect(options.databaseHooks?.user?.create?.before?.({ id: "user" }, null)).resolves.toBeUndefined();
		expect(options.emailAndPassword?.requireEmailVerification).toBe(true);
	});
	it("refuses an OAuth sign-up whose provider did not verify the email", async () => {
		await import("./auth");

		const before = (
			mocks.betterAuth.mock.calls[0]![0] as {
				databaseHooks: {
					user: {
						create: {
							before: (user: { id: string; emailVerified: boolean }, context: unknown) => Promise<unknown>;
						};
					};
				};
			}
		).databaseHooks.user.create.before;

		await expect(
			before({ id: "user", emailVerified: false }, { path: "/callback/:id", body: {} }),
		).rejects.toMatchObject({ body: { code: "email_not_verified" } });
		await expect(
			before({ id: "user", emailVerified: true }, { path: "/callback/:id", body: {} }),
		).resolves.toBeUndefined();
		// Magic links verify the address by being opened.
		await expect(
			before({ id: "user", emailVerified: true }, { path: "/magic-link/verify", body: {} }),
		).resolves.toBeUndefined();
	});
	it("continues verified people to the dashboard without signing in any browser", async () => {
		await import("./auth");
		const { sendVerificationEmail } = await import("@server/infra/email");

		const options = mocks.betterAuth.mock.calls[0]?.[0] as {
			emailVerification: {
				autoSignInAfterVerification?: boolean;
				sendVerificationEmail: (input: { user: { email: string }; url: string }) => Promise<void>;
			};
		};

		await options.emailVerification.sendVerificationEmail({
			user: { email: "example@example.com" },
			url: "http://localhost:3000/api/auth/verify-email?token=test-token&callbackURL=%2F",
		});
		const link = new URL(vi.mocked(sendVerificationEmail).mock.calls.at(-1)?.[1] ?? "");
		expect(link.pathname).toBe("/verify-email");
		expect(link.searchParams.get("token")).toBe("test-token");
		expect(link.searchParams.get("callbackURL")).toBe("/dashboard");
		// Sign-in after verification is bound to the signing-up browser by signupBrowserPlugin.
		expect(options.emailVerification.autoSignInAfterVerification).toBeUndefined();
	});
});
