import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localS3Environment, S3_BUCKET } from "./config";
import { startS3 } from "./server";

const temporaryDirectories: string[] = [];

const servers: Awaited<ReturnType<typeof startS3>>[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => server.stop(true)));
	await Promise.all(
		temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

async function stateFile() {
	const directory = await mkdtemp(join(tmpdir(), "yello-s3-test-"));
	temporaryDirectories.push(directory);

	return join(directory, "state.json");
}

async function start(statePath?: string) {
	const server = await startS3({ port: 0, statePath });
	servers.push(server);
	const env = localS3Environment(server.url.origin);

	const client = new Bun.S3Client({
		endpoint: env.S3_ENDPOINT,
		bucket: env.S3_BUCKET,
		region: env.S3_REGION,
		accessKeyId: env.S3_ACCESS_KEY_ID,
		secretAccessKey: env.S3_SECRET_ACCESS_KEY,
	});

	return { server, client };
}

test("persists binary objects and metadata before acknowledging writes, including overwrite and deletion", async () => {
	const statePath = await stateFile();
	const first = await start(statePath);
	const key = "avatars/binary.webp";
	const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
	await first.client.write(key, bytes, { type: "image/webp" });
	expect(await first.client.exists(key)).toBe(true);
	expect((await first.client.stat(key)).type).toBe("image/webp");
	// A separate instance can read the acknowledged write without graceful shutdown.
	const restored = await start(statePath);
	expect(new Uint8Array(await restored.client.file(key).arrayBuffer())).toEqual(bytes);
	await restored.client.write(key, bytes.slice(64), { type: "image/webp" });
	const overwritten = await start(statePath);
	expect(new Uint8Array(await overwritten.client.file(key).arrayBuffer())).toEqual(bytes.slice(64));
	await overwritten.client.delete(key);
	const deleted = await start(statePath);
	expect(await deleted.client.exists(key)).toBe(false);
});

test("concurrent writes survive restart and a separate worktree starts empty", async () => {
	const statePath = await stateFile();
	const first = await start(statePath);
	await Promise.all(Array.from({ length: 8 }, (_, index) => first.client.write(`avatars/${index}.webp`, `${index}`)));
	const restored = await start(statePath);

	for (let index = 0; index < 8; index++)
		expect(await restored.client.file(`avatars/${index}.webp`).text()).toBe(`${index}`);
	const isolated = await start(await stateFile());
	expect(await isolated.client.exists("avatars/0.webp")).toBe(false);
});

test("rejects corrupt persisted state without replacing it", async () => {
	const statePath = await stateFile();
	await writeFile(statePath, "broken state");
	await expect(start(statePath)).rejects.toThrow();
	expect(await readFile(statePath, "utf8")).toBe("broken state");
});

test("a failed persistence write returns an error and rolls back the in-memory mutation", async () => {
	const directory = await stateFile();
	const statePath = join(directory, "state.json");
	const { server, client } = await start(statePath);
	await rm(directory, { recursive: true });
	await writeFile(directory, "blocks the state directory");
	const response = await fetch(`${server.url}${S3_BUCKET}/avatars/failed.webp`, { method: "PUT", body: "unsaved" });
	expect(response.status).toBe(500);
	expect(await client.exists("avatars/failed.webp")).toBe(false);
});

test("local configuration overrides inherited cloud credentials before Bun initializes", async () => {
	const { server } = await start();

	const inheritedEnvironment = {
		...process.env,
		AWS_ENDPOINT: "https://remote.example",
		AWS_BUCKET: "remote-bucket",
		AWS_ACCESS_KEY_ID: "remote-key",
		AWS_SECRET_ACCESS_KEY: "remote-secret",
		AWS_SESSION_TOKEN: "remote-token",
	};

	const child = Bun.spawn(
		[
			process.execPath,
			"--no-env-file",
			"-e",
			'const url = new URL(Bun.s3.presign("probe")); console.log(JSON.stringify({ origin: url.origin, path: url.pathname, credential: url.searchParams.get("X-Amz-Credential"), token: url.searchParams.get("X-Amz-Security-Token") }));',
		],
		{
			env: {
				...inheritedEnvironment,
				...localS3Environment(server.url.origin),
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);

	const output = JSON.parse(await new Response(child.stdout).text());
	expect(await child.exited).toBe(0);
	expect(output.origin).toBe(server.url.origin);
	expect(output.path).toBe(`/${S3_BUCKET}/probe`);
	expect(output.credential).toStartWith("yello-local/");
	expect(output.token).toBeNull();
});
