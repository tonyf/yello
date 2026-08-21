import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { APIError, getSessionFromCtx } from "better-auth/api";

/**
 * Session-model extension for device-session tracking. A schema-only plugin
 * (like yelloAgentFieldsPlugin) rather than `session.additionalFields`: the
 * top-level option degrades betterAuth's options inference and with it the
 * user/username and api-key endpoint types.
 */
export const yelloSessionFieldsPlugin = {
	id: "yello-session-fields",
	schema: {
		session: {
			fields: {
				// Stamped by stampDeviceSessionClientId for device-authorization
				// sessions; null for browser sessions. Never client-settable.
				clientId: { type: "string", required: false, input: false },
			},
		},
	},
} satisfies BetterAuthPlugin;

/**
 * Every auth endpoint the CLI/TUI calls (paths relative to the /api/auth mount).
 * Device-authorized sessions are confined to this set; growing the CLI's auth
 * surface means growing this list. /device/approve and /device/deny are
 * deliberately absent: a leaked device token must not be able to approve new
 * device codes and mint more sessions.
 */
export const DEVICE_SESSION_ALLOWED_PATHS: ReadonlySet<string> = new Set([
	"/device/code",
	"/device/token",
	"/get-session",
	"/sign-out",
	"/agent/session",
	"/agent/status",
	"/agent/register",
	"/agent/approve-capability",
	"/organization/list",
	"/organization/list-members",
	"/organization/list-teams",
	"/organization/set-active",
	"/organization/create",
	"/organization/invite-member",
	"/organization/remove-member",
]);

/**
 * databaseHooks.session.create.before: persist the device flow's client_id on
 * sessions minted by POST /device/token. The endpoint has already enforced
 * validateClient and client_id === deviceCode.clientId, so the body is trusted.
 * `context` is null for adapter calls made outside an endpoint.
 */
export async function stampDeviceSessionClientId(
	_session: Record<string, unknown>,
	context: GenericEndpointContext | null | undefined,
): Promise<{ data: { clientId: string } } | undefined> {
	if (context?.path !== "/device/token") return undefined;
	const clientId = (context.body as { client_id?: unknown } | undefined)?.client_id;
	if (typeof clientId !== "string" || clientId.length === 0) return undefined;
	return { data: { clientId } };
}

/**
 * hooks.before: device-authorized sessions (non-null clientId) may only call
 * DEVICE_SESSION_ALLOWED_PATHS. This user-level hook runs before the bearer
 * plugin rewrites the Authorization header into the session cookie, so
 * getSessionFromCtx cannot see bearer sessions here — those are resolved
 * directly against the session store. Agent JWTs contain dots, so the
 * split(".") token never matches a session row and they pass through.
 */
export async function denyDeviceSessionOutsideAllowlist(ctx: GenericEndpointContext): Promise<void> {
	if (DEVICE_SESSION_ALLOWED_PATHS.has(ctx.path)) return;

	const cookieSession = await getSessionFromCtx(ctx).catch(() => null);
	let clientId = (cookieSession?.session as { clientId?: string | null } | undefined)?.clientId ?? null;

	if (!clientId) {
		const authHeader = ctx.headers?.get("authorization") ?? "";
		if (authHeader.slice(0, 7).toLowerCase() !== "bearer ") return;
		const token = decodeURIComponent(authHeader.slice(7).trim()).split(".")[0];
		if (!token) return;
		const found = await ctx.context.internalAdapter.findSession(token).catch(() => null);
		clientId = (found?.session as { clientId?: string | null } | undefined)?.clientId ?? null;
	}

	if (clientId) throw new APIError("FORBIDDEN", { message: "Forbidden" });
}
