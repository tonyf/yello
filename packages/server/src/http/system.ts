import { dbPool } from "@server/db";
import { auth } from "@server/features/auth";
import { logger, serializeError } from "@server/infra/logger";
import { checkChatStore } from "@server/infra/s2";
import { Hono } from "hono";
import type { AppEnv } from "./types";

const DATABASE_READY_TIMEOUT_MS = 5_000;

export type SystemRouteDependencies = {
	checkDatabase: () => Promise<unknown>;
	checkChatStore: () => Promise<unknown>;
	getAgentConfiguration: () => Promise<unknown>;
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
	checkChatStore,
	getAgentConfiguration: () => auth.api.getAgentConfiguration(),
};

export function createSystemRoutes(dependencies: SystemRouteDependencies = productionDependencies) {
	return new Hono<AppEnv>({ strict: false })
		.get("/api/ready", async (c) => {
			const results = await Promise.allSettled([dependencies.checkDatabase(), dependencies.checkChatStore()]);
			const names = ["database", "chatStore"] as const;
			const checks = { database: "ok", chatStore: "ok" };
			for (const [index, result] of results.entries()) {
				if (result.status === "rejected") {
					checks[names[index]] = "unreachable";
					logger.error(`readiness: ${names[index]} check failed`, serializeError(result.reason));
				}
			}
			const ready = results.every((result) => result.status === "fulfilled");
			return c.json({ ready, checks }, ready ? 200 : 503);
		})
		.get("/.well-known/agent-configuration", async (c) => c.json(await dependencies.getAgentConfiguration()));
}

export const systemRoutes = createSystemRoutes();
