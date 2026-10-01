import { McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ToolArguments, toolDescriptions, toolInputs, toolNames, type ToolName } from "../../protocol/mcp-tools";

const output = z.object({ ok: z.boolean(), data: z.json().optional(), error: z.json().optional() });

type ToolDispatcher = (
	name: ToolName,
	input: ToolArguments,
	context: ServerContext,
) => Promise<{ ok: boolean; data?: unknown; error?: unknown }>;

/** Native and hosted adapters supply identity and effects; wire schemas and result encoding stay shared. */
export function registerMcpTools(
	server: McpServer,
	call: ToolDispatcher,
	options: { names?: readonly ToolName[]; descriptions?: Partial<Record<ToolName, string>> } = {},
) {
	for (const name of options.names ?? toolNames) {
		const { description, readOnly, idempotent, destructive } = toolDescriptions[name];

		server.registerTool(
			name,
			{
				description: options.descriptions?.[name] ?? description,
				inputSchema: toolInputs[name],
				outputSchema: output,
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
					structuredContent,
					content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
				};
			},
		);
	}
}
