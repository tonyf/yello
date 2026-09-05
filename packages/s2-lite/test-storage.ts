import assert from "node:assert/strict";
import { resolve } from "node:path";
import { AppendInput, AppendRecord, S2, SeqNumMismatchError } from "@s2-dev/streamstore";

const repositoryRoot = resolve(import.meta.dir, "..", "..");
const project = `yello-s2-test-${crypto.randomUUID().slice(0, 8)}`;
const composeArgs = [
	"compose",
	"--project-name",
	project,
	"-f",
	"docker-compose.yml",
	"-f",
	"packages/s2-lite/compose.test.yml",
];

async function docker(args: string[], virtualHosted = false) {
	const child = Bun.spawn(["docker", ...args], {
		cwd: repositoryRoot,
		env: { ...process.env, S2_TEST_VIRTUAL_HOSTED_STYLE_REQUEST: String(virtualHosted) },
		stdout: "pipe",
		stderr: "inherit",
	});
	const output = await new Response(child.stdout).text();
	assert.equal(await child.exited, 0, `docker ${args.join(" ")} failed`);
	return output.trim();
}

async function basin() {
	const address = await docker([...composeArgs, "port", "s2-lite", "8080"]);
	const endpoint = `http://${address}`;
	return new S2({
		accessToken: "ignored",
		endpoints: { account: endpoint, basin: endpoint },
		retry: { appendRetryPolicy: "noSideEffects" },
	}).basin("yello-chats");
}

async function checkStartupGuard() {
	const image = await docker([...composeArgs, "images", "-q", "s2-lite"]);
	const child = Bun.spawn(["docker", "run", "--rm", "--network", "none", image], { stdout: "pipe", stderr: "pipe" });
	const error = await new Response(child.stderr).text();
	assert.notEqual(await child.exited, 0);
	assert.match(error, /S2LITE_BUCKET/);
}

async function exerciseStorage() {
	const store = await basin();
	const name = "chats/persistence";
	const stream = store.stream(name);
	const timestamp = new Date("2020-01-01T00:00:00Z");
	const append = (body: string, matchSeqNum: number) =>
		stream.append(AppendInput.create([AppendRecord.string({ body, timestamp })], { matchSeqNum }));
	const first = await append("before crash", 0);
	assert.equal(first.start.seqNum, 0);
	assert.equal(first.start.timestamp.getTime(), timestamp.getTime());
	await assert.rejects(append("duplicate", 0), SeqNumMismatchError);
	const contenders = await Promise.allSettled([append("writer a", 1), append("writer b", 1)]);
	assert.equal(contenders.filter((result) => result.status === "fulfilled").length, 1);
	assert.equal((await stream.checkTail()).tail.seqNum, 2);
	const config = await store.streams.getConfig({ stream: name });
	assert.deepEqual(config.retentionPolicy, { infinite: {} });
	assert.equal(config.timestamping?.mode, "client-require");
	const before = await stream.read({ start: { from: { seqNum: 0 } } });
	assert.equal(before.records.length, 2);

	await docker([...composeArgs, "kill", "--signal", "SIGKILL", "s2-lite"]);
	await docker([...composeArgs, "up", "-d", "--wait", "s2-lite"]);
	const restored = (await basin()).stream(name);
	assert.deepEqual((await restored.read({ start: { from: { seqNum: 0 } } })).records, before.records);
	assert.equal((await restored.checkTail()).tail.seqNum, 2);

	// Exercise Railway's virtual-hosted addressing against the same durable objects.
	await docker([...composeArgs, "up", "-d", "--force-recreate", "--wait", "s2-lite"], true);
	const virtualStore = await basin();
	const virtualStream = virtualStore.stream(name);
	assert.deepEqual((await virtualStream.read({ start: { from: { seqNum: 0 } } })).records, before.records);
	const controller = new AbortController();
	const session = await virtualStream.readSession({ start: { from: { seqNum: 2 } } }, { signal: controller.signal });
	try {
		const next = session[Symbol.asyncIterator]().next();
		await virtualStream.append(
			AppendInput.create([AppendRecord.string({ body: "after restart", timestamp })], { matchSeqNum: 2 }),
		);
		const received = await Promise.race([
			next,
			Bun.sleep(10_000).then(() => {
				throw new Error("read session timed out");
			}),
		]);
		assert.equal(received.value?.body, "after restart");
		assert.equal(received.value?.seqNum, 2);
	} finally {
		controller.abort();
		await virtualStream.close();
	}
	await virtualStore.streams.delete({ stream: name });
	const deadline = Date.now() + 5_000;
	while ((await virtualStore.streams.list()).streams.length && Date.now() < deadline) await Bun.sleep(100);
	assert.equal((await virtualStore.streams.list()).streams.length, 0);
	console.log(
		"S2 Lite storage: durable acknowledgments, concurrent appends, timestamps, crash recovery, virtual-hosted URLs, streaming, and deletion passed.",
	);
}

try {
	await docker([...composeArgs, "up", "--build", "-d", "--wait", "s2-lite"]);
	await checkStartupGuard();
	await exerciseStorage();
} catch (error) {
	await docker([...composeArgs, "logs", "--tail", "100", "s2-lite"])
		.then(console.error)
		.catch(() => {});
	throw error;
} finally {
	await docker([...composeArgs, "down", "--volumes", "--remove-orphans"]);
}
