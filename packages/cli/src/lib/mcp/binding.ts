import type { ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CliError } from "@/lib/json-output";
import { resolveSessionContext, type SessionContext } from "@/lib/session-context";

/** Supplied by the host adapter, never accepted from model-controlled tool arguments. */
export type ToolBinding = {
	context: SessionContext;
	/** Stable for one native connector across context changes; Codex defaults to its exact thread key. */
	operationReader?: string;
	assertCurrent(): void;
};

export type ToolCaller = { meta?: ServerContext["mcpReq"]["_meta"]; signal: AbortSignal };

export type BindingResolver = (caller: ToolCaller) => ToolBinding;

export const codexBinding: BindingResolver = ({ meta }) => {
	const threadId = z
		.string()
		.regex(/^[a-zA-Z0-9_-]{1,128}$/)
		.safeParse(meta?.threadId);

	if (!threadId.success)
		throw new CliError(
			"Codex must supply this tool call's threadId metadata. Resume or update the host integration.",
			"mcp_context_required",
		);
	const context = resolveSessionContext(undefined, { CODEX_THREAD_ID: threadId.data });

	return { context, assertCurrent() {} };
};
