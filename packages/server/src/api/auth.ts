import { auth } from "@server/lib/auth/auth";
import "dotenv/config";
import {
	isManagedAgentUser,
	isPersonalAgentOwnerUser,
	isRequiredAgentOrganizationManager,
	isYelloLifecycleProtectedUser,
} from "@server/lib/agents/agent-ownership";
import type { AuthType } from "@server/lib/auth/auth";
import {
	canAssignOrganizationRoles,
	canCancelInvitation,
	canCreateOrResendInvitation,
	requireOrgAdmin,
} from "@server/lib/auth/authorization";
import { requireHumanSession } from "@server/lib/auth/human-session";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

type AgentAuthRouteExposure = "allow" | "deny";

/**
 * Exhaustive public policy for the installed Agent Auth route surface.
 * auth-device-policy.test.ts compares this list with the plugin's endpoint
 * manifest so a dependency upgrade cannot silently widen the wildcard mount.
 */
export const AGENT_AUTH_ROUTE_POLICY = {
	"POST /agent/register": {
		exposure: "allow",
		rationale: "Delegated registration; the plugin validates the host JWT and creates a pending agent.",
	},
	"GET /agent/list": { exposure: "deny", rationale: "Human administrative inventory." },
	"GET /agent/get": { exposure: "deny", rationale: "Human administrative record lookup." },
	"POST /agent/update": { exposure: "deny", rationale: "Human administrative mutation." },
	"POST /agent/revoke": { exposure: "deny", rationale: "Would leave the Yello runtime link active." },
	"POST /agent/rotate-key": { exposure: "deny", rationale: "Human administrative key mutation." },
	"POST /agent/reactivate": { exposure: "deny", rationale: "Would bypass Yello runtime lifecycle policy." },
	"GET /agent/session": { exposure: "allow", rationale: "Runtime credential verification/data plane." },
	"POST /agent/cleanup": { exposure: "deny", rationale: "Human administrative destructive mutation." },
	"POST /agent/request-capability": {
		exposure: "allow",
		rationale: "Runtime protocol request; new grants remain pending for Yello approval.",
	},
	"POST /agent/approve-capability": {
		exposure: "deny",
		rationale: "Approval must establish a Yello link through /agent-runtimes/approve.",
	},
	"GET /capability/list": { exposure: "allow", rationale: "Capability discovery." },
	"GET /capability/describe": { exposure: "allow", rationale: "Capability discovery." },
	"POST /capability/execute": { exposure: "allow", rationale: "Grant-checked runtime data plane." },
	"POST /capability/batch-execute": { exposure: "allow", rationale: "Grant-checked runtime data plane." },
	"GET /agent/status": { exposure: "allow", rationale: "Host-authenticated status used by Yello clients." },
	"POST /agent/introspect": { exposure: "allow", rationale: "Token validation/read endpoint." },
	"POST /agent/grant-capability": {
		exposure: "deny",
		rationale: "Would grant capabilities outside Yello ownership and approval policy.",
	},
	"POST /host/create": { exposure: "deny", rationale: "Human administrative host mutation." },
	"POST /host/enroll": { exposure: "deny", rationale: "Unsupported host-enrollment mutation." },
	"GET /host/list": { exposure: "deny", rationale: "Human administrative inventory." },
	"GET /host/get": { exposure: "deny", rationale: "Human administrative record lookup." },
	"POST /host/revoke": { exposure: "deny", rationale: "Would leave affected Yello runtime links active." },
	"POST /host/switch-account": {
		exposure: "deny",
		rationale: "Would reassign or revoke runtimes outside Yello ownership policy.",
	},
	"POST /host/update": { exposure: "deny", rationale: "Human administrative host mutation." },
	"POST /host/rotate-key": { exposure: "deny", rationale: "Human administrative key mutation." },
	"POST /agent/ciba/authorize": { exposure: "deny", rationale: "CIBA is not an enabled Yello approval method." },
	"GET /agent/ciba/pending": { exposure: "deny", rationale: "CIBA is not an enabled Yello approval method." },
	"POST /agent/claim": { exposure: "deny", rationale: "Unsupported ownership mutation." },
} as const satisfies Record<string, { exposure: AgentAuthRouteExposure; rationale: string }>;

const AGENT_AUTH_PREFIXES = ["/agent/", "/host/", "/capability/"] as const;
const AUTH_MOUNT_PATH = "/api/auth";

function getAuthRouterLocalPath(requestPath: string): string | null {
	const mountedPrefix = `${AUTH_MOUNT_PATH}/`;
	if (!requestPath.startsWith(mountedPrefix)) return null;
	return requestPath.slice(AUTH_MOUNT_PATH.length);
}

const enforceAgentAuthPublicRoutePolicy = createMiddleware(async (c, next) => {
	const localPath = getAuthRouterLocalPath(c.req.path);
	if (!localPath || !AGENT_AUTH_PREFIXES.some((prefix) => localPath.startsWith(prefix))) return c.notFound();

	const route = `${c.req.method} ${localPath}` as keyof typeof AGENT_AUTH_ROUTE_POLICY;
	if (AGENT_AUTH_ROUTE_POLICY[route]?.exposure !== "allow") return c.notFound();
	await next();
});

const redactOrganizationInvitationsForNonManagers = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	await next();

	const user = c.get("user");
	if (!user || !c.res.ok || !c.res.headers.get("content-type")?.includes("application/json")) return;

	const payload = (await c.res
		.clone()
		.json()
		.catch(() => null)) as { id?: unknown; invitations?: unknown } | null;
	if (!payload || typeof payload.id !== "string" || !Array.isArray(payload.invitations)) return;

	if (await requireOrgAdmin(user.id, payload.id)) return;

	const headers = new Headers(c.res.headers);
	headers.delete("content-length");
	c.res = new Response(JSON.stringify({ ...payload, invitations: [] }), {
		status: c.res.status,
		statusText: c.res.statusText,
		headers,
	});
});

const requireInvitationManager = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	const user = c.get("user");
	const session = c.get("session");
	const organizationId = c.req.query("organizationId") ?? session?.activeOrganizationId;
	if (!user || !organizationId || !(await requireOrgAdmin(user.id, organizationId))) {
		return c.json({ error: "Forbidden" }, 403);
	}
	await next();
});

const requireInvitationRoleAuthority = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	const user = c.get("user");
	const session = c.get("session");
	const body = (await c.req.raw
		.clone()
		.json()
		.catch(() => null)) as { email?: unknown; organizationId?: unknown; resend?: unknown; role?: unknown } | null;
	if (!user || !body || typeof body.email !== "string") {
		await next();
		return;
	}
	const organizationId = typeof body.organizationId === "string" ? body.organizationId : session?.activeOrganizationId;
	if (!organizationId) {
		await next();
		return;
	}
	const requestedRole = Array.isArray(body.role) ? body.role.join(",") : String(body.role ?? "");
	if (
		!(await canCreateOrResendInvitation({
			userId: user.id,
			organizationId,
			email: body.email,
			requestedRole,
			resend: body.resend === true,
		}))
	) {
		return c.json({ error: "Only organization owners can manage owner invitations" }, 403);
	}
	await next();
});

const requireInvitationCancelAuthority = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	const user = c.get("user");
	const body = (await c.req.raw
		.clone()
		.json()
		.catch(() => null)) as { invitationId?: unknown } | null;
	if (!user || !body || typeof body.invitationId !== "string") {
		await next();
		return;
	}
	if (!(await canCancelInvitation(user.id, body.invitationId))) {
		return c.json({ error: "Only organization owners can cancel owner invitations" }, 403);
	}
	await next();
});

const requireMemberRoleAuthority = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	const user = c.get("user");
	const session = c.get("session");
	const body = (await c.req.raw
		.clone()
		.json()
		.catch(() => null)) as { organizationId?: unknown; role?: unknown } | null;
	if (!user || !body || (typeof body.role !== "string" && !Array.isArray(body.role))) {
		await next();
		return;
	}
	if (Array.isArray(body.role) && !body.role.every((role) => typeof role === "string")) {
		await next();
		return;
	}
	const organizationId = typeof body.organizationId === "string" ? body.organizationId : session?.activeOrganizationId;
	if (!organizationId) {
		await next();
		return;
	}
	if (!(await canAssignOrganizationRoles(user.id, organizationId, body.role as string | string[]))) {
		return c.json({ error: "Only organization owners can assign the owner role" }, 403);
	}
	await next();
});

function readAdminTarget(
	body: unknown,
): { userId: string; changesRole: boolean; assignsAgentRole: boolean; bansUser: boolean } | null {
	if (!body || typeof body !== "object") return null;
	const record = body as Record<string, unknown>;
	if (typeof record.userId !== "string") return null;
	const data = record.data;
	const hasTopLevelRole = Object.hasOwn(record, "role");
	const hasNestedRole = !!data && typeof data === "object" && Object.hasOwn(data, "role");
	const requestedRoleValues = [
		...(hasTopLevelRole ? [record.role] : []),
		...(hasNestedRole ? [(data as Record<string, unknown>).role] : []),
	].flatMap((role) => (Array.isArray(role) ? role : [role]));
	const requestedRoles = requestedRoleValues
		.filter((role): role is string => typeof role === "string")
		.flatMap((role) => role.split(","))
		.map((role) => role.trim());
	return {
		userId: record.userId,
		changesRole: hasTopLevelRole || hasNestedRole,
		assignsAgentRole: requestedRoles.includes("agent"),
		bansUser:
			record.banned === true ||
			(!!data && typeof data === "object" && (data as Record<string, unknown>).banned === true),
	};
}

function hasGlobalAdminRole(role: string | null | undefined): boolean {
	return role?.split(",").some((candidate) => candidate.trim() === "admin") ?? false;
}

const protectYelloManagedUsersFromGenericAdmin = createMiddleware<{ Variables: AuthType }>(async (c, next) => {
	const localPath = getAuthRouterLocalPath(c.req.path);
	// Preserve Better Auth's own unauthenticated response and avoid disclosing
	// whether an arbitrary target id is lifecycle-protected.
	const caller = c.get("user");
	if (!caller || !localPath || c.req.method !== "POST") {
		await next();
		return;
	}
	// Better Auth owns the generic admin authorization response. Only callers
	// that are already global admins may reach Yello's target classification;
	// otherwise the lifecycle lookup would become a protected-user oracle.
	if (!hasGlobalAdminRole(caller.role)) {
		await next();
		return;
	}
	const body = await c.req.raw
		.clone()
		.json()
		.catch(() => null);
	const target = readAdminTarget(body);
	if (!target) {
		await next();
		return;
	}

	if (localPath === "/admin/remove-user" && (await isYelloLifecycleProtectedUser(target.userId))) {
		return c.json(
			{
				error: "Managed agents, personal agent owners, and required managers of agent-owning organizations cannot be deleted through generic administration",
			},
			403,
		);
	}
	if (
		(localPath === "/admin/ban-user" || (localPath === "/admin/update-user" && target.bansUser)) &&
		(await isRequiredAgentOrganizationManager(target.userId))
	) {
		return c.json({ error: "Required managers of agent-owning organizations cannot be banned" }, 403);
	}
	if ((localPath === "/admin/set-role" || localPath === "/admin/update-user") && target.changesRole) {
		if (await isManagedAgentUser(target.userId)) {
			return c.json({ error: "Managed agent roles cannot be changed" }, 403);
		}
		if (
			target.assignsAgentRole &&
			((await isPersonalAgentOwnerUser(target.userId)) || (await isRequiredAgentOrganizationManager(target.userId)))
		) {
			return c.json(
				{ error: "Personal agent owners and required organization managers cannot be assigned the agent role" },
				403,
			);
		}
	}
	await next();
});

const app = new Hono<{ Variables: AuthType }>()
	.use("/agent/*", enforceAgentAuthPublicRoutePolicy)
	.use("/host/*", enforceAgentAuthPublicRoutePolicy)
	.use("/capability/*", enforceAgentAuthPublicRoutePolicy)
	.use("/organization/get-full-organization", requireHumanSession, redactOrganizationInvitationsForNonManagers)
	.use("/organization/list-invitations", requireHumanSession, requireInvitationManager)
	.use("/organization/invite-member", requireHumanSession, requireInvitationRoleAuthority)
	.use("/organization/cancel-invitation", requireHumanSession, requireInvitationCancelAuthority)
	.use("/organization/update-member-role", requireHumanSession, requireMemberRoleAuthority)
	.use("/admin/remove-user", protectYelloManagedUsersFromGenericAdmin)
	.use("/admin/ban-user", protectYelloManagedUsersFromGenericAdmin)
	.use("/admin/set-role", protectYelloManagedUsersFromGenericAdmin)
	.use("/admin/update-user", protectYelloManagedUsersFromGenericAdmin)
	.use("/device", requireHumanSession)
	.use("/device/approve", requireHumanSession)
	.use("/device/deny", requireHumanSession)
	.on(["POST", "GET"], "*", (c) => auth.handler(c.req.raw));

export default app;
