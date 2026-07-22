import { auth } from "@/lib/auth";
import "dotenv/config";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import {
	isManagedAgentUser,
	isPersonalAgentOwnerUser,
	isRequiredAgentOrganizationManager,
	isYelloLifecycleProtectedUser,
} from "@/lib/agent-ownership";
import type { AuthType } from "@/lib/auth";
import {
	canAssignOrganizationRoles,
	canCancelInvitation,
	canCreateOrResendInvitation,
	requireOrgAdmin,
} from "@/lib/authorization";
import { requireHumanSession } from "@/lib/human-session";

export type AuthRouteExposure = "allow" | "deny";

/**
 * Exhaustive exposure policy for every routable endpoint installed in auth.api.
 * The matching test fails on either dependency-added endpoints or stale entries.
 */
export const AUTH_ROUTE_POLICY: Record<string, { exposure: AuthRouteExposure; rationale: string }> = {
	"GET /account-info": { exposure: "deny", rationale: "Unused OAuth account-info surface." },
	"GET /admin/get-user": { exposure: "deny", rationale: "Generic Better Auth admin reads are not public API." },
	"GET /admin/list-users": { exposure: "deny", rationale: "Generic Better Auth admin reads are not public API." },
	"GET /agent-configuration": { exposure: "deny", rationale: "Unused Agent Auth configuration discovery." },
	"GET /agent/ciba/pending": { exposure: "deny", rationale: "CIBA is not an enabled Yello approval method." },
	"GET /agent/get": { exposure: "deny", rationale: "Human administrative agent lookup." },
	"GET /agent/list": { exposure: "deny", rationale: "Human administrative agent inventory." },
	"GET /agent/session": {
		exposure: "allow",
		rationale: "Agent runtime caller verifies its delegated runtime credential and session.",
	},
	"GET /agent/status": {
		exposure: "allow",
		rationale: "Agent host caller reads the status required by the runtime protocol.",
	},
	"GET /api-key/get": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated first-party API-key management caller.",
	},
	"GET /api-key/list": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated first-party API-key management caller.",
	},
	"GET /callback/:id": { exposure: "deny", rationale: "Unused OAuth callback surface." },
	"GET /capability/describe": {
		exposure: "allow",
		rationale: "Agent runtime caller discovers the installed capability contract.",
	},
	"GET /capability/list": {
		exposure: "allow",
		rationale: "Agent runtime caller discovers the installed capability list.",
	},
	"GET /delete-user/callback": { exposure: "deny", rationale: "User deletion is not exposed through Better Auth." },
	"GET /device": { exposure: "deny", rationale: "Device verification is handled by the Yello device-auth UI." },
	"GET /error": { exposure: "deny", rationale: "Better Auth diagnostic endpoint is not application API." },
	"GET /get-session": {
		exposure: "allow",
		rationale: "Web application caller reads its current browser session.",
	},
	"GET /host/get": { exposure: "deny", rationale: "Human administrative host lookup." },
	"GET /host/list": { exposure: "deny", rationale: "Human administrative host inventory." },
	"GET /list-accounts": { exposure: "deny", rationale: "Unused linked-account management surface." },
	"GET /list-sessions": { exposure: "deny", rationale: "Unused session-management surface." },
	"GET /ok": { exposure: "deny", rationale: "Better Auth diagnostic endpoint is not application API." },
	"GET /open-api/generate-schema": { exposure: "deny", rationale: "Better Auth schema generation is not public API." },
	"GET /organization/get-active-member": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"GET /organization/get-active-member-role": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"GET /organization/get-full-organization": {
		exposure: "allow",
		rationale:
			"Temporary allowance for an authenticated web organization caller; Yello redacts invitations when required.",
	},
	"GET /organization/get-invitation": {
		exposure: "allow",
		rationale: "Temporary allowance for a web organization invitation caller.",
	},
	"GET /organization/list": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"GET /organization/list-invitations": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"GET /organization/list-members": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"GET /organization/list-team-members": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"GET /organization/list-teams": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"GET /organization/list-user-invitations": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web invitee caller.",
	},
	"GET /organization/list-user-teams": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"GET /reference": { exposure: "deny", rationale: "Better Auth reference UI is not public application API." },
	"GET /reset-password/:token": {
		exposure: "allow",
		rationale: "Web password-reset caller validates the reset token before submitting a new password.",
	},
	"GET /verify-email": {
		exposure: "allow",
		rationale: "Web email-verification caller completes an emailed verification link.",
	},
	"POST /admin/ban-user": { exposure: "deny", rationale: "Generic Better Auth admin mutations are not public API." },
	"POST /admin/create-user": {
		exposure: "deny",
		rationale: "Generic Better Auth admin mutations are not public API.",
	},
	"POST /admin/has-permission": {
		exposure: "deny",
		rationale: "Generic Better Auth admin permission checks are not public API.",
	},
	"POST /admin/impersonate-user": {
		exposure: "deny",
		rationale: "Generic Better Auth impersonation is not public API.",
	},
	"POST /admin/list-user-sessions": {
		exposure: "deny",
		rationale: "Generic Better Auth session administration is not public API.",
	},
	"POST /admin/remove-user": { exposure: "deny", rationale: "Generic Better Auth user deletion is not public API." },
	"POST /admin/revoke-user-session": {
		exposure: "deny",
		rationale: "Generic Better Auth session administration is not public API.",
	},
	"POST /admin/revoke-user-sessions": {
		exposure: "deny",
		rationale: "Generic Better Auth session administration is not public API.",
	},
	"POST /admin/set-role": { exposure: "deny", rationale: "Generic Better Auth role mutation is not public API." },
	"POST /admin/set-user-password": {
		exposure: "deny",
		rationale: "Generic Better Auth password administration is not public API.",
	},
	"POST /admin/stop-impersonating": {
		exposure: "deny",
		rationale: "Generic Better Auth impersonation is not public API.",
	},
	"POST /admin/unban-user": { exposure: "deny", rationale: "Generic Better Auth admin mutations are not public API." },
	"POST /admin/update-user": {
		exposure: "deny",
		rationale: "Generic Better Auth admin mutations are not public API.",
	},
	"POST /agent/approve-capability": {
		exposure: "deny",
		rationale: "Approval must establish a Yello link through /agent-runtimes/approve.",
	},
	"POST /agent/ciba/authorize": { exposure: "deny", rationale: "CIBA is not an enabled Yello approval method." },
	"POST /agent/claim": { exposure: "deny", rationale: "Unsupported ownership mutation." },
	"POST /agent/cleanup": { exposure: "deny", rationale: "Human administrative destructive mutation." },
	"POST /agent/grant-capability": {
		exposure: "deny",
		rationale: "Would grant capabilities outside Yello ownership and approval policy.",
	},
	"POST /agent/introspect": {
		exposure: "allow",
		rationale: "Agent runtime caller validates and introspects its protocol token.",
	},
	"POST /agent/reactivate": { exposure: "deny", rationale: "Would bypass Yello runtime lifecycle policy." },
	"POST /agent/register": {
		exposure: "allow",
		rationale: "Agent host caller delegates registration; the plugin validates its host JWT.",
	},
	"POST /agent/request-capability": {
		exposure: "allow",
		rationale: "Agent runtime caller requests a capability that remains pending for Yello approval.",
	},
	"POST /agent/revoke": { exposure: "deny", rationale: "Would leave the Yello runtime link active." },
	"POST /agent/rotate-key": { exposure: "deny", rationale: "Human administrative agent-key mutation." },
	"POST /agent/update": { exposure: "deny", rationale: "Human administrative agent mutation." },
	"POST /api-key/create": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated first-party API-key management caller.",
	},
	"POST /api-key/delete": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated first-party API-key management caller.",
	},
	"POST /api-key/update": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated first-party API-key management caller.",
	},
	"POST /autumn/aggregateEvents": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/attach": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/createReferralCode": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/getEntity": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/getOrCreateCustomer": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/listEvents": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/listPlans": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/multiAttach": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/openCustomerPortal": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/previewAttach": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/previewMultiAttach": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/previewUpdateSubscription": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/redeemReferralCode": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/setupPayment": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /autumn/updateSubscription": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web billing caller through Autumn.",
	},
	"POST /callback/:id": { exposure: "deny", rationale: "Unused OAuth callback surface." },
	"POST /capability/batch-execute": {
		exposure: "allow",
		rationale: "Agent runtime caller executes a grant-checked capability batch.",
	},
	"POST /capability/execute": {
		exposure: "allow",
		rationale: "Agent runtime caller executes a grant-checked capability.",
	},
	"POST /change-email": { exposure: "deny", rationale: "Unused email-change surface." },
	"POST /change-password": { exposure: "deny", rationale: "Unused authenticated password-change surface." },
	"POST /delete-user": { exposure: "deny", rationale: "User deletion is not exposed through Better Auth." },
	"POST /device/approve": { exposure: "deny", rationale: "Device approval is handled by the Yello device-auth UI." },
	"POST /device/code": {
		exposure: "allow",
		rationale: "CLI or TUI device client caller starts the device authorization protocol.",
	},
	"POST /device/deny": { exposure: "deny", rationale: "Device denial is handled by the Yello device-auth UI." },
	"POST /device/token": {
		exposure: "allow",
		rationale: "CLI or TUI device client caller polls the device authorization protocol.",
	},
	"POST /get-access-token": { exposure: "deny", rationale: "Unused OAuth access-token surface." },
	"POST /get-session": { exposure: "deny", rationale: "Web session reads use the exact GET endpoint." },
	"POST /host/create": { exposure: "deny", rationale: "Human administrative host mutation." },
	"POST /host/enroll": { exposure: "deny", rationale: "Unsupported host-enrollment mutation." },
	"POST /host/revoke": { exposure: "deny", rationale: "Would leave affected Yello runtime links active." },
	"POST /host/rotate-key": { exposure: "deny", rationale: "Human administrative host-key mutation." },
	"POST /host/switch-account": {
		exposure: "deny",
		rationale: "Would reassign or revoke runtimes outside Yello ownership policy.",
	},
	"POST /host/update": { exposure: "deny", rationale: "Human administrative host mutation." },
	"POST /link-social": { exposure: "deny", rationale: "Unused social-account linking surface." },
	"POST /organization/accept-invitation": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization invitee caller.",
	},
	"POST /organization/add-team-member": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"POST /organization/cancel-invitation": {
		exposure: "allow",
		rationale:
			"Temporary allowance for an authenticated web organization manager caller; Yello enforces role authority.",
	},
	"POST /organization/check-slug": {
		exposure: "allow",
		rationale: "Temporary allowance for a web organization setup caller.",
	},
	"POST /organization/create": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization creator caller.",
	},
	"POST /organization/create-team": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"POST /organization/delete": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization owner caller.",
	},
	"POST /organization/has-permission": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"POST /organization/invite-member": {
		exposure: "allow",
		rationale:
			"Temporary allowance for an authenticated web organization manager caller; Yello enforces role authority.",
	},
	"POST /organization/leave": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization member caller.",
	},
	"POST /organization/reject-invitation": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization invitee caller.",
	},
	"POST /organization/remove-member": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"POST /organization/remove-team": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"POST /organization/remove-team-member": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"POST /organization/set-active": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"POST /organization/set-active-team": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization caller.",
	},
	"POST /organization/update": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"POST /organization/update-member-role": {
		exposure: "allow",
		rationale:
			"Temporary allowance for an authenticated web organization manager caller; Yello enforces owner-role authority.",
	},
	"POST /organization/update-team": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web organization manager caller.",
	},
	"POST /refresh-token": { exposure: "deny", rationale: "Unused OAuth refresh-token surface." },
	"POST /request-password-reset": {
		exposure: "allow",
		rationale: "Web password-reset caller requests the reset email flow.",
	},
	"POST /reset-password": {
		exposure: "allow",
		rationale: "Web password-reset caller submits a new password with its reset token.",
	},
	"POST /revoke-other-sessions": { exposure: "deny", rationale: "Unused session-management surface." },
	"POST /revoke-session": { exposure: "deny", rationale: "Unused session-management surface." },
	"POST /revoke-sessions": { exposure: "deny", rationale: "Unused session-management surface." },
	"POST /send-verification-email": {
		exposure: "allow",
		rationale: "Web signup caller requests an email verification message.",
	},
	"POST /sign-in/email": {
		exposure: "allow",
		rationale: "Web application caller signs in with email and password.",
	},
	"POST /sign-in/social": { exposure: "deny", rationale: "Social sign-in providers are not configured." },
	"POST /sign-out": { exposure: "allow", rationale: "Web application caller signs out its browser session." },
	"POST /sign-up/email": {
		exposure: "allow",
		rationale: "Web application caller creates an invite-gated email account.",
	},
	"POST /unlink-account": { exposure: "deny", rationale: "Unused linked-account management surface." },
	"POST /update-session": { exposure: "deny", rationale: "Unused generic session-update surface." },
	"POST /update-user": {
		exposure: "allow",
		rationale: "Temporary allowance for an authenticated web onboarding caller updating its own user fields.",
	},
	"POST /verify-password": { exposure: "deny", rationale: "Unused password-verification surface." },
};

const AUTH_MOUNT_PATH = "/api/auth";

function getAuthRouterLocalPath(requestPath: string): string | null {
	const mountedPrefix = `${AUTH_MOUNT_PATH}/`;
	if (!requestPath.startsWith(mountedPrefix)) return null;
	return requestPath.slice(AUTH_MOUNT_PATH.length);
}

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
	.use("/device/deny", requireHumanSession);

for (const [route, policy] of Object.entries(AUTH_ROUTE_POLICY)) {
	if (policy.exposure !== "allow") continue;
	const [method, path] = route.split(" ") as ["GET" | "POST", string];
	app.on(method, path, (c) => auth.handler(c.req.raw));
}

app.all("*", (c) => c.notFound());

export default app;
