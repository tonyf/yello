import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadVerified, verifyFile } from "./download";

const cleanups: (() => Promise<unknown> | void)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(response: () => Response) {
	const root = await mkdtemp(join(tmpdir(), "privacy-download-"));
	const server = Bun.serve({ port: 0, fetch: response });
	cleanups.push(
		() => server.stop(true),
		() => rm(root, { recursive: true, force: true }),
	);

	return { root, path: join(root, "model.gguf"), url: `http://127.0.0.1:${server.port}/asset` };
}

const content = "verified model content";

const digest = new Bun.CryptoHasher("sha256").update(content).digest("hex");

test("streams and activates verified assets", async () => {
	const f = await fixture(() => new Response(content));
	await downloadVerified(f.url, f.path, digest, content.length);
	expect(await verifyFile(f.path, digest, content.length)).toBe(true);
	expect(await verifyFile(f.path, digest, content.length + 1)).toBe(false);
	expect(await readdir(f.root)).toEqual(["model.gguf"]);
});

test("keeps a slow progressing download alive beyond the idle deadline", async () => {
	const f = await fixture(() => {
		let offset = 0;
		let cancelled = false;

		return new Response(
			new ReadableStream({
				async pull(controller) {
					await Bun.sleep(40);

					if (cancelled) return;
					controller.enqueue(Buffer.from(content[offset++]!));

					if (offset === content.length) controller.close();
				},
				cancel() {
					cancelled = true;
				},
			}),
		);
	});

	await downloadVerified(f.url, f.path, digest, content.length, undefined, 150);
	expect(await verifyFile(f.path, digest, content.length)).toBe(true);
});

test("stalled downloads time out and preserve the previous asset", async () => {
	const f = await fixture(
		() =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(Buffer.from(content.slice(0, 5)));
					},
				}),
			),
	);

	await writeFile(f.path, "previous");
	await expect(downloadVerified(f.url, f.path, digest, content.length, undefined, 150)).rejects.toThrow();
	expect(await readFile(f.path, "utf8")).toBe("previous");
	expect(await readdir(f.root)).toEqual(["model.gguf"]);
});

test.each(["checksum", "oversize", "http", "truncated"])(
	"%s failures preserve the previous model and remove staging files",
	async (failure) => {
		const f = await fixture(() => {
			if (failure === "http") return new Response("failed", { status: 503 });

			if (failure === "truncated") return new Response(content.slice(0, 5));

			return new Response(content);
		});

		await writeFile(f.path, "previous");
		await expect(
			downloadVerified(
				f.url,
				f.path,
				failure === "checksum" ? "0".repeat(64) : digest,
				failure === "oversize" ? 2 : content.length,
			),
		).rejects.toThrow();
		expect(await readFile(f.path, "utf8")).toBe("previous");
		expect(await readdir(f.root)).toEqual(["model.gguf"]);
	},
);
