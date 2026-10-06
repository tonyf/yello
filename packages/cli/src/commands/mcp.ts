import { define } from "gunshi";
import { CliError } from "@/lib/json-output";

export default define({
	name: "mcp",
	description: "Serve native Yello tools over stdio using trusted host session context",
	args: { via: { type: "string", required: true, description: "Host adapter: codex" } },
	run: async ({ values }) => {
		if (values.via !== "codex")
			throw new CliError(
				"Use --via codex. Claude Code uses the bundled channel; pi uses its native extension.",
				"invalid_arguments",
			);

		const [{ serveStdio, StdioServerTransport }, { AgentTools }, { codexBinding }, { createAgentMcpServer }] =
			await Promise.all([
				import("@modelcontextprotocol/server/stdio"),
				import("@/lib/mcp/tools"),
				import("@/lib/mcp/binding"),
				import("@/lib/mcp/server"),
			]);

		const tools = new AgentTools(codexBinding);
		const transport = new StdioServerTransport();
		let done = () => {};

		const stopped = new Promise<void>((resolve) => {
			done = resolve;
		});

		const handle = serveStdio(
			() => {
				const server = createAgentMcpServer(tools);
				server.server.onclose = done;

				return server;
			},
			{ transport, onerror: (error) => process.stderr.write(`Yello MCP: ${error.message}\n`) },
		);

		const stop = () => {
			void handle.close().finally(done);
		};

		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);

		try {
			await stopped;
		} finally {
			tools.close();
			await handle.close();
			process.removeListener("SIGINT", stop);
			process.removeListener("SIGTERM", stop);
		}
	},
});
