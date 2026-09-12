import { join } from "node:path";
import { basicProcessEnvironment, ManagedProcess } from "./managed-process";
import { allocateLoopbackPort } from "./ports";

export type RedisInstance = {
	url: string;
	process?: ManagedProcess;
};

export async function startRedis(repositoryRoot: string): Promise<RedisInstance> {
	const externalUrl = process.env.YELLO_E2E_REDIS_URL;

	if (externalUrl) return { url: externalUrl };

	const port = allocateLoopbackPort();

	const child = new ManagedProcess({
		name: "Redis",
		command: [process.execPath, "run", "main.ts"],
		cwd: join(repositoryRoot, "packages", "redis"),
		env: {
			...basicProcessEnvironment(),
			HOST: "127.0.0.1",
			PORT: String(port),
		},
	});

	await child.waitForLine(/Redis server running/, 20_000);

	return { url: `redis://127.0.0.1:${port}`, process: child };
}
