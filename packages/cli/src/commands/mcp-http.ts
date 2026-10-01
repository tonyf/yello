import { define } from "gunshi";
import { CliError } from "@/lib/json-output";

export default define({
	name: "mcp-http",
	description: "Serve OAuth-bound MCP with local privacy inference behind a configured HTTPS proxy",
	args: {
		api: { type: "string", required: true, description: "Trusted Yello API HTTPS origin" },
		resource: { type: "string", required: true, description: "Public HTTPS MCP resource URL served by this process" },
		issuer: { type: "string", required: true, description: "Yello OAuth issuer URL" },
		port: { type: "number", default: 3199, description: "Loopback listen port" },
	},
	run: async ({ values }) => {
		if (!Number.isInteger(values.port) || values.port < 1 || values.port > 65535)
			throw new CliError("Use a listen port between 1 and 65535.", "invalid_arguments");
		const { createLocalMcpHttp } = await import("@/lib/mcp/http-server");
		const mcp = createLocalMcpHttp({ api: values.api, resource: values.resource, issuer: values.issuer });
		const server = Bun.serve({ hostname: "127.0.0.1", port: values.port, idleTimeout: 60, fetch: mcp.fetch });
		let done = () => {};

		const stopped = new Promise<void>((resolve) => {
			done = resolve;
		});

		const stop = () => {
			void mcp.close().finally(() => {
				void server.stop(true);
				done();
			});
		};

		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
		process.stderr.write(`Yello local MCP listening on 127.0.0.1:${server.port} for ${mcp.config.resource}\n`);

		try {
			await stopped;
		} finally {
			await mcp.close();
			await server.stop(true);
			process.removeListener("SIGINT", stop);
			process.removeListener("SIGTERM", stop);
		}
	},
});
