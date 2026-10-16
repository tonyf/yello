import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AGENT_CAPABILITY_NAMES } from "../../protocol/capabilities";
import { ToolArguments, toolDescriptions, toolInputs, toolNames, type ToolName } from "../../protocol/mcp-tools";

const output = z.object({ ok: z.boolean(), data: z.json().optional(), error: z.json().optional() });

type McpToolError = z.infer<typeof output>["error"];

type ToolDispatcher = (
	name: ToolName,
	input: ToolArguments,
	context: ServerContext,
) => Promise<{ ok: boolean; data?: unknown; error?: unknown }>;

export function mcpAuthenticationMeta(
	error: McpToolError,
	resourceMetadataUrl: string | undefined,
	scopes: readonly string[] = [],
) {
	const parsed = z
		.object({ status: z.union([z.literal(401), z.literal(403)]), code: z.string().optional() })
		.safeParse(error);

	if (!resourceMetadataUrl || !parsed.success) return undefined;
	const capability = AGENT_CAPABILITY_NAMES.find((name) => parsed.data.code === `Requires capability ${name}`);

	if (
		parsed.data.status === 403 &&
		!capability &&
		!["hosted_agent_grant_required", "hosted_request_scope_required"].includes(parsed.data.code ?? "")
	)
		return undefined;
	const requiredScopes = capability ? [capability] : scopes;

	return {
		"mcp/www_authenticate": [
			`Bearer resource_metadata="${resourceMetadataUrl}", error="${parsed.data.status === 401 ? "invalid_token" : "insufficient_scope"}"${parsed.data.status === 403 && requiredScopes.length ? `, scope="${requiredScopes.join(" ")}"` : ""}`,
		],
	};
}

/** Native and hosted adapters supply identity and effects; wire schemas and result encoding stay shared. */
export function registerMcpTools(
	server: McpServer,
	call: ToolDispatcher,
	options: {
		names?: readonly ToolName[];
		descriptions?: Partial<Record<ToolName, string>>;
		scopes?: Partial<Record<ToolName, readonly string[]>>;
		resourceMetadataUrl?: string;
	} = {},
) {
	for (const name of options.names ?? toolNames) {
		const { description, readOnly, idempotent, destructive } = toolDescriptions[name];
		const securitySchemes = options.scopes ? [{ type: "oauth2", scopes: options.scopes[name] ?? [] }] : undefined;

		server.registerTool(
			name,
			{
				description: options.descriptions?.[name] ?? description,
				inputSchema: toolInputs[name],
				outputSchema: output,
				_meta: securitySchemes ? { securitySchemes } : undefined,
				annotations: {
					readOnlyHint: readOnly,
					destructiveHint: destructive ?? false,
					idempotentHint: idempotent,
					openWorldHint: true,
				},
			},
			async (input: ToolArguments, context: ServerContext) => {
				const result = await call(name, ToolArguments.parse(input), context);

				// Remove undefined optional fields once for text and structured clients alike.
				const structuredContent = output.parse(JSON.parse(JSON.stringify(result)));

				return {
					isError: !result.ok,
					_meta: !result.ok
						? mcpAuthenticationMeta(structuredContent.error, options.resourceMetadataUrl, options.scopes?.[name])
						: undefined,
					structuredContent,
					content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
				};
			},
		);
	}
}
