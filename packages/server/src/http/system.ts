import { Scalar } from "@scalar/hono-api-reference";
import { getOpenApiMarkdown } from "@server/api/index";
import { dbPool } from "@server/db";
import { auth } from "@server/features/auth";
import { logger, serializeError } from "@server/infra/logger";
import { Hono } from "hono";
import type { AppEnv } from "./types";

const DATABASE_READY_TIMEOUT_MS = 5_000;

export type SystemRouteDependencies = {
	checkDatabase: () => Promise<unknown>;
	getAgentConfiguration: () => Promise<unknown>;
	getLlmsMarkdown: () => Promise<string>;
};

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
			}),
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

const productionDependencies: SystemRouteDependencies = {
	checkDatabase: () => withTimeout(dbPool`select 1`, DATABASE_READY_TIMEOUT_MS),
	getAgentConfiguration: () => auth.api.getAgentConfiguration(),
	getLlmsMarkdown: getOpenApiMarkdown,
};

export function createSystemRoutes(dependencies: SystemRouteDependencies = productionDependencies) {
	return new Hono<AppEnv>({ strict: false })
		.get(
			"/docs",
			Scalar((c) => ({
				url: "/api/openapi",
				nonce: c.get("secureHeadersNonce"),
			})),
		)
		.get("/api/ready", async (c) => {
			try {
				await dependencies.checkDatabase();
				return c.json({ ready: true, checks: { database: "ok" } } as const);
			} catch (error) {
				logger.error("readiness: database check failed", serializeError(error));
				return c.json({ ready: false, checks: { database: "unreachable" } } as const, 503);
			}
		})
		.get("/.well-known/agent-configuration", async (c) => c.json(await dependencies.getAgentConfiguration()))
		.get("/llms.txt", async (c) => c.text(await dependencies.getLlmsMarkdown()));
}

export const systemRoutes = createSystemRoutes();
