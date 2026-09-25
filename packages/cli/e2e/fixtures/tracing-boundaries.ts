import "../../src/instrument";
import { get } from "node:http";
import * as Sentry from "@sentry/bun";

const server = Bun.serve({ port: 0, fetch: () => new Response("local content") });

try {
	await Sentry.startSpan({ name: "boundary command", op: "cli.command" }, async () => {
		await fetch(`http://127.0.0.1:${server.port}/private-connector-path?secret=local-only`);
		await new Promise<void>((resolve, reject) => {
			get(`http://127.0.0.1:${server.port}/private-connector-path?secret=local-only`, (response) => {
				response.resume();
				response.on("end", resolve);
			}).on("error", reject);
		});
	});
} finally {
	server.stop(true);
	await Sentry.close(2000);
}
