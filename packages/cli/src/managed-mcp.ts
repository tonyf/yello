import { z } from "zod";
import { localMcpConfig } from "./lib/mcp/http-client";
import { createLocalMcpHttp } from "./lib/mcp/http-server";
import { runtimeReady } from "./lib/privacy/assets";
import { LocalPiiDetector } from "./lib/privacy/detect";
import { verifyFile } from "./lib/privacy/download";
import { PRIVACY_MODELS } from "./lib/privacy/manifest";
import { PrivacyWorker } from "./lib/privacy/worker";

/** Deployment entrypoint; never downloads assets or persists request bodies. */
export async function startManagedMcp(env: Record<string, string | undefined>) {
	const config = z
		.object({
			YELLO_MCP_API_URL: z.url(),
			YELLO_MCP_RESOURCE_URL: z.url(),
			YELLO_MCP_ISSUER_URL: z.url(),
			YELLO_MCP_LOCAL_GATEWAY_KEY: z.string().min(32),
			YELLO_PRIVACY_RUNTIME: z.string().min(1),
			YELLO_PRIVACY_MODEL: z.string().min(1),
			PORT: z.coerce.number().int().min(1).max(65535).default(8080),
		})
		.parse(env);

	const connection = localMcpConfig({
		api: config.YELLO_MCP_API_URL,
		resource: config.YELLO_MCP_RESOURCE_URL,
		issuer: config.YELLO_MCP_ISSUER_URL,
		gatewayKey: config.YELLO_MCP_LOCAL_GATEWAY_KEY,
	});

	const model = PRIVACY_MODELS.f16;

	if (
		!(await runtimeReady(config.YELLO_PRIVACY_RUNTIME)) ||
		!(await verifyFile(config.YELLO_PRIVACY_MODEL, model.sha256, model.bytes))
	)
		throw new Error("Managed privacy assets failed verification");
	let ready = false;

	const detector = new LocalPiiDetector(async (signal) => {
		const worker = new PrivacyWorker(config.YELLO_PRIVACY_RUNTIME, config.YELLO_PRIVACY_MODEL, 0.5, 1, 25_000);

		try {
			await worker.ready(signal);

			return worker;
		} catch (error) {
			await worker.close();
			throw error;
		}
	}, 0);

	const detect: typeof detector.detect = async (content, signal) => {
		try {
			const report = await detector.detect(content, signal);
			ready = true;

			return report;
		} catch (error) {
			ready = false;
			throw error;
		}
	};

	const check = async () => {
		const report = await detect("Email alice@example.com for the privacy readiness check.");

		if (!report.spans.some((span) => span.category === "email")) {
			ready = false;
			throw new Error("Managed privacy self-test failed");
		}
	};

	await check();

	const mcp = createLocalMcpHttp(connection, {
		detector: detect,
		privacy: { location: "yello-cloud", status: async () => ({ ready }) },
	});

	const server = Bun.serve({
		hostname: "::",
		port: config.PORT,
		idleTimeout: 0,
		fetch: async (request) => {
			if (new URL(request.url).pathname === "/cloud") return mcp.dispatchManaged(request);

			if (new URL(request.url).pathname === "/ready") {
				try {
					await check();

					const backend = await fetch(new URL("/api/ready", connection.api), {
						signal: AbortSignal.timeout(5000),
						redirect: "manual",
					});

					return Response.json({ ready: ready && backend.ok }, { status: ready && backend.ok ? 200 : 503 });
				} catch {
					return Response.json({ ready: false }, { status: 503 });
				}
			}

			return mcp.fetch(request);
		},
	});

	const close = async () => {
		const stopped = server.stop();
		await mcp.close();
		await detector.close();
		await stopped;
	};

	return { server, close };
}

if (import.meta.main) {
	const runtime = await startManagedMcp(process.env);

	for (const signal of ["SIGTERM", "SIGINT"] as const)
		process.once(signal, () => {
			const deadline = setTimeout(() => process.exit(1), 8000);
			void runtime.close().then(() => {
				clearTimeout(deadline);
				process.exit(0);
			});
		});
	console.log("Managed MCP gateway ready");
}
