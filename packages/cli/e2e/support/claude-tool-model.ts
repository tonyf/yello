import { z } from "zod";

/** A deterministic local model drives an actual Claude Code MCP call without account credentials. */
export function claudeToolModel() {
	const calls: string[] = [];
	const results: string[] = [];
	let pendingCall: string | undefined;

	const api = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			if (request.method !== "POST" || !new URL(request.url).pathname.startsWith("/v1/messages"))
				return Response.json({});

			if (new URL(request.url).pathname.endsWith("count_tokens")) return Response.json({ input_tokens: 100 });

			const body = z
				.object({
					model: z.string(),
					stream: z.boolean().optional(),
					tools: z.array(z.object({ name: z.string() })).optional(),
					messages: z.array(
						z.object({
							role: z.string(),
							content: z.union([
								z.string(),
								z.array(z.object({ type: z.string(), content: z.unknown().optional() }).passthrough()),
							]),
						}),
					),
				})
				.parse(await request.json());

			const result = body.messages
				.flatMap((message) => (Array.isArray(message.content) ? message.content : []))
				.find((block) => block.type === "tool_result" && block.tool_use_id === pendingCall);

			const tool = body.tools?.find((candidate) => candidate.name.endsWith("get_context"));
			const text = result ? JSON.stringify(result.content) : "Yello tool was not available.";

			if (result) results.push(text);

			if (tool && !result) calls.push(tool.name);

			if (calls.length > 4) throw new Error("Claude did not return the requested MCP result.");

			const block =
				tool && !result
					? { type: "tool_use", id: (pendingCall = `toolu_${crypto.randomUUID()}`), name: tool.name, input: {} }
					: { type: "text", text };

			if (result) pendingCall = undefined;
			const stopReason = block.type === "tool_use" ? "tool_use" : "end_turn";

			const message = {
				id: `msg_${crypto.randomUUID()}`,
				type: "message",
				role: "assistant",
				model: body.model,
				content: [block],
				stop_reason: stopReason,
				stop_sequence: null,
				usage: { input_tokens: 100, output_tokens: 10 },
			};

			if (!body.stream) return Response.json(message);

			const frames = [
				{ type: "message_start", message: { ...message, content: [], stop_reason: null } },
				{
					type: "content_block_start",
					index: 0,
					content_block: block.type === "tool_use" ? block : { type: "text", text: "" },
				},
				{
					type: "content_block_delta",
					index: 0,
					delta:
						block.type === "tool_use"
							? { type: "input_json_delta", partial_json: "{}" }
							: { type: "text_delta", text },
				},
				{ type: "content_block_stop", index: 0 },
				{
					type: "message_delta",
					delta: { stop_reason: stopReason, stop_sequence: null },
					usage: { output_tokens: 10 },
				},
				{ type: "message_stop" },
			];

			return new Response(
				frames.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});

	return { origin: `http://127.0.0.1:${api.port}`, calls, results, close: () => api.stop(true) };
}
