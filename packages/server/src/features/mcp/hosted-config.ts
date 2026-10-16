import { z } from "zod";

const httpsUrl = z.url().refine((raw) => {
	const url = new URL(raw);

	return (
		url.protocol === "https:" &&
		!url.username &&
		!url.password &&
		!url.search &&
		!url.hash &&
		(url.href === raw || (url.pathname === "/" && url.origin === raw))
	);
}, "Hosted MCP requires canonical HTTPS URLs");

/** Explicit deployment opt-in. Missing or invalid dependencies fail before routes or workers start. */
export function readHostedMcpConfig(env: Record<string, string | undefined>) {
	if (!env.YELLO_MCP_RESOURCE_URL) return undefined;
	const resource = httpsUrl.parse(env.YELLO_MCP_RESOURCE_URL);
	const authUrl = new URL(httpsUrl.parse(env.BETTER_AUTH_URL));
	const webUrl = new URL(httpsUrl.parse(env.WEB_URL));

	if (
		new URL(resource).pathname !== "/mcp" ||
		!["/", "/api/auth"].includes(authUrl.pathname) ||
		webUrl.pathname !== "/"
	)
		throw new Error("Hosted MCP requires a /mcp resource, an auth origin or /api/auth URL, and a web origin");
	const issuer = new URL("/api/auth", authUrl).href;
	const hostProbeOwnerId = z.uuid().optional().parse(env.YELLO_MCP_HOST_PROBE_OWNER_ID);

	if (hostProbeOwnerId && env.RAILWAY_ENVIRONMENT_NAME !== "mcp-host-probe")
		throw new Error("Host probes require the isolated mcp-host-probe environment");
	const localGatewayKey = z.string().min(32).max(4096).optional().parse(env.YELLO_MCP_LOCAL_GATEWAY_KEY);

	const gatewayUrl = env.YELLO_MCP_GATEWAY_URL
		? z
				.url()
				.refine((raw) => {
					const url = new URL(raw);

					return (
						url.protocol === "http:" &&
						(url.hostname.endsWith(".railway.internal") || url.hostname === "127.0.0.1") &&
						!url.username &&
						!url.password &&
						!url.search &&
						!url.hash &&
						url.pathname === "/"
					);
				}, "Managed MCP requires an explicit private gateway origin")
				.parse(env.YELLO_MCP_GATEWAY_URL)
		: undefined;

	if (gatewayUrl && !localGatewayKey) throw new Error("Managed MCP requires the gateway key");
	const chatAgents = env.YELLO_MCP_CHAT_AGENTS === "1";

	requireChatAgentGateway(chatAgents, gatewayUrl, localGatewayKey);

	const config = {
		resource,
		issuer,
		jwksUrl: `${issuer}/jwks`,
		loginPage: `${webUrl.origin}/mcp/login`,
		ownerApprovalPage: `${webUrl.origin}/mcp/authorize`,
		consentPage: `${webUrl.origin}/mcp/authorize`,
		events: { encryptionKey: z.string().min(32).max(4096).parse(env.YELLO_MCP_WEBHOOK_ENCRYPTION_KEY) },
	};

	const managed: typeof config & { gatewayUrl?: string; hostProbeOwnerId?: string; chatAgents?: boolean } = config;

	if (chatAgents) managed.chatAgents = true;

	if (hostProbeOwnerId) managed.hostProbeOwnerId = hostProbeOwnerId;

	if (gatewayUrl) managed.gatewayUrl = gatewayUrl;

	if (localGatewayKey) return { ...managed, localGatewayKey };

	return managed;
}

export const hostedMcpConfig = readHostedMcpConfig(process.env);

function requireChatAgentGateway(enabled: boolean, origin: string | undefined, key: string | undefined) {
	if (enabled && (!origin || !key)) throw new Error("Cloud chat agents require the managed gateway");
}
