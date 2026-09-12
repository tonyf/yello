import { expect, test } from "bun:test";
import { StorageGate } from "./storage-gate";

test("storage gate preserves compressed upstream bytes for the downstream client", async () => {
	const content = "A directional stream response with enough repeated content. ".repeat(100);
	const compressed = Bun.gzipSync(content);

	const upstream = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: () => new Response(compressed, { headers: { "content-encoding": "gzip" } }),
	});

	const proxy = new StorageGate(upstream.url.origin);

	try {
		const raw = await fetch(proxy.origin, { decompress: false });
		expect(raw.headers.get("content-encoding")).toBe("gzip");
		expect(await raw.bytes()).toEqual(compressed);
		const decoded = await fetch(proxy.origin);
		expect(await decoded.text()).toBe(content);
	} finally {
		proxy.close();
		upstream.stop(true);
	}
});
