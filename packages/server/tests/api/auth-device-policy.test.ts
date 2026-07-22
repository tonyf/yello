import { Hono } from "hono";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthType } from "@/lib/auth";

const {
	mockAuthHandler,
	mockCanAssignOrganizationRoles,
	mockCanCancelInvitation,
	mockCanCreateOrResendInvitation,
	mockIsManagedAgentUser,
	mockIsPersonalAgentOwnerUser,
	mockIsRequiredAgentOrganizationManager,
	mockIsYelloLifecycleProtectedUser,
	mockRequireOrgAdmin,
} = vi.hoisted(() => ({
	mockAuthHandler: vi.fn(
		async () =>
			new Response(JSON.stringify({ forwarded: true }), {
				status: 200,
				headers: { "content-type": "application/json" },
			}),
	),
	mockCanAssignOrganizationRoles: vi.fn(),
	mockCanCancelInvitation: vi.fn(),
	mockCanCreateOrResendInvitation: vi.fn(),
	mockIsManagedAgentUser: vi.fn(),
	mockIsPersonalAgentOwnerUser: vi.fn(),
	mockIsRequiredAgentOrganizationManager: vi.fn(),
	mockIsYelloLifecycleProtectedUser: vi.fn(),
	mockRequireOrgAdmin: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
	auth: { handler: (...args: unknown[]) => mockAuthHandler(...args) },
}));
vi.mock("@/lib/authorization", () => ({
	canAssignOrganizationRoles: (...args: unknown[]) => mockCanAssignOrganizationRoles(...args),
	canCancelInvitation: (...args: unknown[]) => mockCanCancelInvitation(...args),
	canCreateOrResendInvitation: (...args: unknown[]) => mockCanCreateOrResendInvitation(...args),
	requireOrgAdmin: (...args: unknown[]) => mockRequireOrgAdmin(...args),
}));
vi.mock("@/lib/agent-ownership", () => ({
	isManagedAgentUser: (...args: unknown[]) => mockIsManagedAgentUser(...args),
	isPersonalAgentOwnerUser: (...args: unknown[]) => mockIsPersonalAgentOwnerUser(...args),
	isRequiredAgentOrganizationManager: (...args: unknown[]) => mockIsRequiredAgentOrganizationManager(...args),
	isYelloLifecycleProtectedUser: (...args: unknown[]) => mockIsYelloLifecycleProtectedUser(...args),
}));
vi.mock("dotenv/config", () => ({}));

const { default: authRouter } = await import("@/api/auth");
const { AUTH_ROUTE_POLICY } = await import("@/lib/auth-route-policy");

const human = { id: "human-1", role: "user" } as NonNullable<AuthType["user"]>;
const globalAdmin = { id: "global-admin", role: "admin" } as NonNullable<AuthType["user"]>;
const compositeGlobalAdmin = { id: "composite-global-admin", role: "admin,user" } as NonNullable<AuthType["user"]>;
const memberHuman = { id: "human-member", role: "user" } as NonNullable<AuthType["user"]>;
const agent = { id: "agent-1", role: "agent" } as NonNullable<AuthType["user"]>;
const session = { id: "session-1", userId: human.id } as NonNullable<AuthType["session"]>;
const adminSession = { id: "admin-session", userId: globalAdmin.id } as NonNullable<AuthType["session"]>;

function appFor(caller: Pick<AuthType, "user" | "session" | "agentSession">) {
	return new Hono<{ Variables: AuthType }>()
		.use("*", async (c, next) => {
			c.set("user", caller.user);
			c.set("session", caller.session);
			c.set("agentSession", caller.agentSession);
			await next();
		})
		.route("/api/auth", authRouter);
}

const authPath = (path: string) => `/api/auth${path}`;

beforeEach(() => {
	mockAuthHandler.mockClear();
	mockCanAssignOrganizationRoles.mockReset();
	mockCanAssignOrganizationRoles.mockResolvedValue(true);
	mockCanCancelInvitation.mockReset();
	mockCanCancelInvitation.mockResolvedValue(true);
	mockCanCreateOrResendInvitation.mockReset();
	mockCanCreateOrResendInvitation.mockResolvedValue(true);
	mockIsManagedAgentUser.mockReset();
	mockIsManagedAgentUser.mockResolvedValue(false);
	mockIsPersonalAgentOwnerUser.mockReset();
	mockIsPersonalAgentOwnerUser.mockResolvedValue(false);
	mockIsRequiredAgentOrganizationManager.mockReset();
	mockIsRequiredAgentOrganizationManager.mockResolvedValue(false);
	mockIsYelloLifecycleProtectedUser.mockReset();
	mockIsYelloLifecycleProtectedUser.mockResolvedValue(false);
	mockRequireOrgAdmin.mockReset();
	mockRequireOrgAdmin.mockResolvedValue({ id: "member-1", role: "admin" });
	mockAuthHandler.mockResolvedValue(
		new Response(JSON.stringify({ forwarded: true }), {
			status: 200,
			headers: { "content-type": "application/json" },
		}),
	);
});

describe("Better Auth device policy", () => {
	test.each([
		["managed agent", globalAdmin, "agent-1"],
		["personal agent owner", globalAdmin, "owner-1"],
		["managed agent for a composite-role admin", compositeGlobalAdmin, "agent-1"],
	] as const)("rejects generic admin deletion of a %s before Better Auth", async (_label, caller, userId) => {
		mockIsYelloLifecycleProtectedUser.mockResolvedValue(true);
		const res = await appFor({
			user: caller,
			session: { ...adminSession, userId: caller.id },
			agentSession: null,
		}).request(authPath("/admin/remove-user"), {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ userId }),
		});

		expect(res.status).toBe(403);
		expect(mockIsYelloLifecycleProtectedUser).toHaveBeenCalledWith(userId);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test.each([
		["/admin/set-role", { userId: "org-owner-1", role: "agent" }],
		["/admin/set-role", { userId: "org-owner-1", role: "agent,user" }],
		["/admin/update-user", { userId: "org-owner-1", data: { role: "agent" } }],
	] as const)("rejects assigning the agent role to a required organization manager through %s", async (path, body) => {
		mockIsRequiredAgentOrganizationManager.mockResolvedValue(true);
		const res = await appFor({ user: globalAdmin, session: adminSession, agentSession: null }).request(
			authPath(path),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			},
		);

		expect(res.status).toBe(403);
		expect(mockIsRequiredAgentOrganizationManager).toHaveBeenCalledWith(body.userId);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test.each([
		["/admin/ban-user", { userId: "org-owner-1", banReason: "test" }],
		["/admin/update-user", { userId: "org-owner-1", data: { banned: true } }],
	] as const)("rejects disabling a required organization manager through %s before Better Auth", async (path, body) => {
		mockIsRequiredAgentOrganizationManager.mockResolvedValue(true);
		const res = await appFor({ user: globalAdmin, session: adminSession, agentSession: null }).request(
			authPath(path),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			},
		);

		expect(res.status).toBe(403);
		expect(mockIsRequiredAgentOrganizationManager).toHaveBeenCalledWith(body.userId);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("runs admin protection middleware, then denies otherwise safe generic admin mutations", async () => {
		const app = appFor({ user: globalAdmin, session: adminSession, agentSession: null });
		for (const [path, body] of [
			["/admin/set-role", { userId: "replaceable-owner", role: "agent" }],
			["/admin/ban-user", { userId: "replaceable-owner", banReason: "test" }],
		] as const) {
			expect(
				(
					await app.request(authPath(path), {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					})
				).status,
			).toBe(404);
		}
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("does not classify admin removal targets for non-admin callers", async () => {
		const app = appFor({ user: human, session, agentSession: null });
		const responses = [];
		for (const targetProtected of [false, true]) {
			mockIsYelloLifecycleProtectedUser.mockResolvedValue(targetProtected);
			responses.push(
				await app.request(authPath("/admin/remove-user"), {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ userId: targetProtected ? "managed-agent" : "ordinary-user" }),
				}),
			);
		}

		expect(responses.map((response) => response.status)).toEqual([404, 404]);
		expect(mockIsYelloLifecycleProtectedUser).not.toHaveBeenCalled();
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test.each([
		["/admin/set-role", { userId: "agent-1", role: "user" }],
		["/admin/update-user", { userId: "agent-1", data: { role: "user", name: "Changed" } }],
	] as const)("rejects managed-agent role mutation through %s", async (path, body) => {
		mockIsManagedAgentUser.mockResolvedValue(true);
		const res = await appFor({ user: globalAdmin, session: adminSession, agentSession: null }).request(
			authPath(path),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			},
		);

		expect(res.status).toBe(403);
		expect(mockIsManagedAgentUser).toHaveBeenCalledWith(body.userId);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test.each([
		["/admin/set-role", { userId: "owner-1", role: "agent" }],
		["/admin/update-user", { userId: "owner-1", data: { role: "agent" } }],
		["/admin/update-user", { userId: "owner-1", role: "admin", data: { role: "agent" } }],
	] as const)("rejects assigning the agent role to a personal agent owner through %s", async (path, body) => {
		mockIsPersonalAgentOwnerUser.mockResolvedValue(true);
		const res = await appFor({ user: globalAdmin, session: adminSession, agentSession: null }).request(
			authPath(path),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			},
		);

		expect(res.status).toBe(403);
		expect(mockIsPersonalAgentOwnerUser).toHaveBeenCalledWith(body.userId);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("denies a personal agent owner's otherwise safe global role change", async () => {
		mockIsPersonalAgentOwnerUser.mockResolvedValue(true);
		const res = await appFor({ user: globalAdmin, session: adminSession, agentSession: null }).request(
			authPath("/admin/set-role"),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ userId: "owner-1", role: "admin" }),
			},
		);

		expect(res.status).toBe(404);
		expect(mockIsPersonalAgentOwnerUser).not.toHaveBeenCalled();
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("denies Better Auth admin operations for ordinary humans", async () => {
		const app = appFor({ user: globalAdmin, session: adminSession, agentSession: null });
		for (const [path, body] of [
			["/admin/remove-user", { userId: "ordinary-human" }],
			["/admin/set-role", { userId: "ordinary-human", role: "admin" }],
			["/admin/update-user", { userId: "ordinary-human", data: { role: "admin" } }],
		] as const) {
			expect(
				(
					await app.request(authPath(path), {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(body),
					})
				).status,
			).toBe(404);
		}
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test.each([
		"/device",
		"/device/approve",
		"/device/deny",
	])("rejects an agent session on %s before Better Auth", async (path) => {
		const res = await appFor({ user: agent, session: { ...session, userId: agent.id }, agentSession: null }).request(
			authPath(path),
			{ method: path === "/device" ? "GET" : "POST" },
		);

		expect(res.status).toBe(403);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("runs the human-session guard before denying device approval", async () => {
		const res = await appFor({ user: human, session, agentSession: null }).request(authPath("/device/approve"), {
			method: "POST",
		});
		expect(res.status).toBe(404);
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("leaves public device-code creation and token polling unguarded", async () => {
		const app = appFor({ user: null, session: null, agentSession: null });

		for (const path of ["/device/code", "/device/token"]) {
			const res = await app.request(authPath(path), { method: "POST" });
			expect(res.status).toBe(200);
		}
		expect(mockAuthHandler).toHaveBeenCalledTimes(2);
	});

	describe("exact Better Auth route exposure", () => {
		const concretePath = (path: string) => path.replace(/:[^/]+/g, "test-value");

		test("forwards every explicitly allowed exact method/path", async () => {
			const allowedRoutes = Object.entries(AUTH_ROUTE_POLICY)
				.filter(([, policy]) => policy.exposure === "allow")
				.map(([route]) => route);
			const app = appFor({
				user: human,
				session: { ...session, activeOrganizationId: "org-1" },
				agentSession: null,
			});

			for (const route of allowedRoutes) {
				const [method, path] = route.split(" ") as [string, string];
				const res = await app.request(authPath(concretePath(path)), { method });
				expect(res.status, route).toBe(200);
			}
			expect(mockAuthHandler).toHaveBeenCalledTimes(allowedRoutes.length);
		});

		test("rejects every explicitly denied method/path without invoking Better Auth", async () => {
			const deniedRoutes = Object.entries(AUTH_ROUTE_POLICY)
				.filter(([, policy]) => policy.exposure === "deny")
				.map(([route]) => route);
			const app = appFor({ user: globalAdmin, session: adminSession, agentSession: null });

			for (const route of deniedRoutes) {
				const [method, path] = route.split(" ") as [string, string];
				const res = await app.request(authPath(concretePath(path)), { method });
				expect(res.status, route).toBe(404);
			}
			expect(mockAuthHandler).not.toHaveBeenCalled();
		});

		test.each([
			["POST", "/future-plugin-route"],
			["GET", "/agent/register"],
			["POST", "/agent/register/extra"],
			["GET", "/sign-in/email"],
		] as const)("fails closed for unknown or wrong-method route %s %s", async (method, path) => {
			const res = await appFor({ user: human, session, agentSession: null }).request(authPath(path), { method });
			expect(res.status).toBe(404);
			expect(mockAuthHandler).not.toHaveBeenCalled();
		});

		test.each([
			["POST", "/api/authx/agent/register"],
			["POST", "/api/auth-agent/register"],
		] as const)("does not treat a lookalike mount as an auth route: %s %s", async (method, path) => {
			const res = await appFor({ user: human, session, agentSession: null }).request(path, { method });
			expect(res.status).toBe(404);
			expect(mockAuthHandler).not.toHaveBeenCalled();
		});
	});

	test("redacts organization invitations from an ordinary member at the mounted auth boundary", async () => {
		mockRequireOrgAdmin.mockResolvedValue(null);
		mockAuthHandler.mockResolvedValue(
			new Response(
				JSON.stringify({
					id: "org-1",
					members: [{ userId: human.id, role: "member" }],
					invitations: [{ id: "invite-1", email: "private@example.com", role: "owner" }],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			),
		);

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/get-full-organization?organizationId=org-1"),
		);

		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			id: "org-1",
			members: [{ userId: human.id, role: "member" }],
			invitations: [],
		});
		expect(mockRequireOrgAdmin).toHaveBeenCalledWith(human.id, "org-1");
	});

	test("preserves organization invitations for an admin at the mounted auth boundary", async () => {
		mockRequireOrgAdmin.mockResolvedValue({ id: "member-1", role: "member,admin" });
		mockAuthHandler.mockResolvedValue(
			new Response(
				JSON.stringify({
					id: "org-1",
					invitations: [{ id: "invite-1", email: "invitee@example.com", role: "member" }],
				}),
				{ status: 200, headers: { "content-type": "application/json" } },
			),
		);

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/get-full-organization?organizationId=org-1"),
		);

		expect(await res.json()).toMatchObject({
			invitations: [{ id: "invite-1", email: "invitee@example.com", role: "member" }],
		});
	});

	test("rejects the sibling invitation-list endpoint for an ordinary member", async () => {
		mockRequireOrgAdmin.mockResolvedValue(null);

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/list-invitations?organizationId=org-1"),
		);

		expect(res.status).toBe(403);
		expect(mockRequireOrgAdmin).toHaveBeenCalledWith(human.id, "org-1");
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("forwards the sibling invitation-list endpoint for an admin", async () => {
		mockRequireOrgAdmin.mockResolvedValue({ id: "member-1", role: "admin" });

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/list-invitations?organizationId=org-1"),
		);

		expect(res.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
	});

	test("rejects a disguised owner-invitation resend before Better Auth", async () => {
		mockCanCreateOrResendInvitation.mockResolvedValue(false);

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/invite-member"),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					organizationId: "org-1",
					email: "owner@example.com",
					role: "member",
					resend: true,
				}),
			},
		);

		expect(res.status).toBe(403);
		expect(mockCanCreateOrResendInvitation).toHaveBeenCalledWith({
			userId: human.id,
			organizationId: "org-1",
			email: "owner@example.com",
			requestedRole: "member",
			resend: true,
		});
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("forwards an owner-authorized invitation resend", async () => {
		mockCanCreateOrResendInvitation.mockResolvedValue(true);

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/invite-member"),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ organizationId: "org-1", email: "owner@example.com", role: "owner", resend: true }),
			},
		);

		expect(res.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
	});

	test("rejects admin cancellation of an owner invitation before Better Auth", async () => {
		mockCanCancelInvitation.mockResolvedValue(false);

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/cancel-invitation"),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ invitationId: "invite-owner" }),
			},
		);

		expect(res.status).toBe(403);
		expect(mockCanCancelInvitation).toHaveBeenCalledWith(human.id, "invite-owner");
		expect(mockAuthHandler).not.toHaveBeenCalled();
	});

	test("forwards owner-authorized invitation cancellation", async () => {
		mockCanCancelInvitation.mockResolvedValue(true);

		const res = await appFor({ user: human, session, agentSession: null }).request(
			authPath("/organization/cancel-invitation"),
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ invitationId: "invite-owner" }),
			},
		);

		expect(res.status).toBe(200);
		expect(mockAuthHandler).toHaveBeenCalledOnce();
	});

	describe("organization member role transitions", () => {
		test.each([
			["other member with owner", "member-other", "owner"],
			["self with spaced owner", "member-admin", "admin, owner"],
			["other member with owner first", "member-other", "owner,admin"],
			["other member with whitespace", "member-other", " admin ,  owner "],
			["other member with an array", "member-other", ["admin", " owner "]],
		] as const)("rejects an admin updating %s", async (_case, memberId, role) => {
			mockCanAssignOrganizationRoles.mockResolvedValue(false);

			const res = await appFor({
				user: human,
				session: { ...session, activeOrganizationId: "org-1" },
				agentSession: null,
			}).request(authPath("/organization/update-member-role"), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ memberId, role }),
			});

			expect(res.status).toBe(403);
			expect(mockCanAssignOrganizationRoles).toHaveBeenCalledWith(human.id, "org-1", role);
			expect(mockAuthHandler).not.toHaveBeenCalled();
		});

		test("rejects an ordinary member assigning owner to themselves", async () => {
			mockCanAssignOrganizationRoles.mockResolvedValue(false);

			const res = await appFor({
				user: memberHuman,
				session: { ...session, userId: memberHuman.id, activeOrganizationId: "org-1" },
				agentSession: null,
			}).request(authPath("/organization/update-member-role"), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ memberId: "member-self", role: " admin, owner " }),
			});

			expect(res.status).toBe(403);
			expect(mockCanAssignOrganizationRoles).toHaveBeenCalledWith(memberHuman.id, "org-1", " admin, owner ");
			expect(mockAuthHandler).not.toHaveBeenCalled();
		});

		test.each([
			["self", "member-owner", "owner"],
			["other", "member-other", "admin, owner"],
			["array", "member-other", ["owner", "admin"]],
		] as const)("forwards an owner updating %s to an owner-containing role", async (_case, memberId, role) => {
			mockCanAssignOrganizationRoles.mockResolvedValue(true);

			const res = await appFor({ user: human, session, agentSession: null }).request(
				authPath("/organization/update-member-role"),
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ organizationId: "org-1", memberId, role }),
				},
			);

			expect(res.status).toBe(200);
			expect(mockCanAssignOrganizationRoles).toHaveBeenCalledWith(human.id, "org-1", role);
			expect(mockAuthHandler).toHaveBeenCalledOnce();
		});

		test.each([
			"admin",
			"member",
			"owner-support",
			"coowner,admin",
		])("preserves ordinary or deceptively named role update %s", async (role) => {
			const res = await appFor({
				user: human,
				session: { ...session, activeOrganizationId: "org-1" },
				agentSession: null,
			}).request(authPath("/organization/update-member-role"), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ memberId: "member-other", role }),
			});

			expect(res.status).toBe(200);
			expect(mockCanAssignOrganizationRoles).toHaveBeenCalledWith(human.id, "org-1", role);
			expect(mockAuthHandler).toHaveBeenCalledOnce();
		});

		test("rejects non-human callers before evaluating role authority", async () => {
			const res = await appFor({
				user: agent,
				session: { ...session, userId: agent.id },
				agentSession: null,
			}).request(authPath("/organization/update-member-role"), {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ organizationId: "org-1", memberId: "member-other", role: "owner" }),
			});

			expect(res.status).toBe(403);
			expect(mockCanAssignOrganizationRoles).not.toHaveBeenCalled();
			expect(mockAuthHandler).not.toHaveBeenCalled();
		});
	});
});
