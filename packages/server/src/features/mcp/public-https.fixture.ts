import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer, request as httpsRequest, type RequestOptions } from "node:https";
import { createServer as createTcpServer, type Socket } from "node:net";
import type { TLSSocket } from "node:tls";
import { z } from "zod";
import { createPublicHttpsTransport } from "./public-https";

async function probePublicHttpsFallback(cert: Buffer, port: number, delivered: () => number) {
	const stalledSockets = new Set<Socket>();

	const blackhole = createTcpServer((socket) => {
		stalledSockets.add(socket);
		socket.once("close", () => stalledSockets.delete(socket));
	});

	await new Promise<void>((resolve, reject) => {
		blackhole.once("error", reject);
		blackhole.listen(0, "127.0.0.1", resolve);
	});
	const stalledAddress = z.object({ port: z.number().int().positive() }).parse(blackhole.address());
	const limits = { methods: ["GET", "HEAD", "POST"], requestBytes: 262_144, responseBytes: 65_536, timeoutMs: 2_000 };

	try {
		const alternatives = [
			{ address: "2001:4860:4860::8888", family: 6 },
			{ address: "93.184.216.34", family: 4 },
			{ address: "1.1.1.1", family: 4 },
		];

		const attempts: string[] = [];
		let lookups = 0;

		function fallbackTransport(mode: "refused" | "stalled" | "all-stalled") {
			return createPublicHttpsTransport({
				resolve: async () => {
					lookups++;

					return alternatives;
				},
				request: (options, callback) => {
					const selected = alternatives.find((entry) => entry.address === options.hostname);

					assert.ok(selected);
					assert.equal(options.family, selected.family);
					assert.equal(options.lookup, undefined);
					assert.equal(options.rejectUnauthorized, true);
					attempts.push(selected.address);
					const stalled = mode === "all-stalled" || (mode === "stalled" && selected.family === 6);

					return httpsRequest(
						{
							...options,
							hostname: mode === "refused" && selected.family === 6 ? "::1" : "127.0.0.1",
							family: mode === "refused" && selected.family === 6 ? 6 : 4,
							port: stalled ? stalledAddress.port : port,
							ca: cert,
						},
						callback,
					);
				},
			});
		}

		const fallback = fallbackTransport("refused");
		const deliveredBeforeFallback = delivered();

		const retried = await fallback(
			new Request("https://transport.test/path", { method: "POST", body: "once" }),
			limits,
		);

		assert.deepEqual(
			attempts,
			alternatives.slice(0, 2).map((entry) => entry.address),
		);
		assert.equal(lookups, 1);
		assert.equal(delivered(), deliveredBeforeFallback + 1);
		assert.equal((await retried.json()).body, Buffer.from("once").toString("base64"));
		attempts.length = 0;
		const stalledFallback = await fallbackTransport("stalled")(new Request("https://transport.test/path"), limits);

		assert.equal((await stalledFallback.json()).host, "transport.test");
		assert.deepEqual(
			attempts,
			alternatives.slice(0, 2).map((entry) => entry.address),
		);

		for (const [target, patch, error] of [
			["https://wrong.test/path", {}, /certificate|altname|hostname/i],
			["https://transport.test/redirect", {}, /public_https_redirect_forbidden/],
			["https://transport.test/large", { responseBytes: 16 }, /public_https_response_too_large/],
			["https://transport.test/invalid-status", {}, /public_https_invalid_status/],
			["https://transport.test/stall", { timeoutMs: 100 }, /public_https_deadline_exceeded/],
		] as const) {
			attempts.length = 0;
			await assert.rejects(
				fallback(new Request(target, { method: "POST", body: "once" }), { ...limits, ...patch }),
				error,
			);
			assert.deepEqual(
				attempts,
				alternatives.slice(0, 2).map((entry) => entry.address),
			);
		}

		attempts.length = 0;
		const began = performance.now();

		await assert.rejects(
			fallbackTransport("all-stalled")(new Request("https://transport.test/path"), { ...limits, timeoutMs: 150 }),
			/public_https_deadline_exceeded/,
		);
		assert.ok(performance.now() - began < 1_000);
		assert.deepEqual(
			attempts,
			alternatives.map((entry) => entry.address),
		);
		attempts.length = 0;
		const cancelled = new AbortController();
		const cancelTimer = setTimeout(() => cancelled.abort(new Error("caller_cancelled")), 10);

		try {
			await assert.rejects(
				fallbackTransport("all-stalled")(
					new Request("https://transport.test/path", { signal: cancelled.signal }),
					limits,
				),
				/caller_cancelled/,
			);
			assert.deepEqual(attempts, [alternatives[0]?.address]);
		} finally {
			clearTimeout(cancelTimer);
		}

		return {
			dualStackFallback: true,
			stalledHandshakeFallback: true,
			postHandshakeNoRetry: true,
			fallbackDeadlineShared: true,
			fallbackCancellation: true,
		};
	} finally {
		for (const socket of stalledSockets) socket.destroy();
		await new Promise<void>((resolve) => blackhole.close(() => resolve()));
	}
}

/** Synthetic TLS adapter routes the already-pinned public IP to a local test server. */
export async function probePublicHttpsRuntime(keyPath: string, certificatePath: string) {
	const cert = readFileSync(certificatePath);
	let calls = 0;
	let closedStall: (() => void) | undefined;

	const server = createServer({ key: readFileSync(keyPath), cert }, async (incoming, response) => {
		calls++;
		const chunks: Buffer[] = [];

		for await (const chunk of incoming) chunks.push(Buffer.from(chunk));

		if (incoming.url === "/redirect") {
			response.writeHead(302, { location: "https://localhost/secret" }).end();

			return;
		}

		if (incoming.url === "/large") {
			response.end("x".repeat(2_000));

			return;
		}

		if (incoming.url === "/stall") {
			response.once("close", () => closedStall?.());
			response.write("partial");

			return;
		}

		if (incoming.url === "/upgrade") {
			response.writeHead(101, { connection: "upgrade", upgrade: "websocket" }).end();

			return;
		}

		if (incoming.url === "/not-modified") {
			response.writeHead(304, { etag: '"synthetic"' }).end();

			return;
		}

		if (incoming.url === "/invalid-status") {
			response.writeHead(600).end();

			return;
		}

		response.setHeader("content-type", "application/json");
		// SAFETY: this HTTPS server accepts requests only after establishing a TLSSocket.
		response.end(
			JSON.stringify({
				host: incoming.headers.host,
				sni: (incoming.socket as TLSSocket).servername,
				path: incoming.url,
				method: incoming.method,
				body: Buffer.concat(chunks).toString("base64"),
			}),
		);
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = z.object({ port: z.number().int().positive() }).parse(server.address());

	let resolutions = 0;
	let connections = 0;
	const seen: RequestOptions[] = [];

	const transport = createPublicHttpsTransport({
		resolve: async (hostname) => {
			assert.ok(["transport.test", "wrong.test"].includes(hostname));
			resolutions++;

			return [{ address: "93.184.216.34", family: 4 }];
		},
		request: (options, callback) => {
			connections++;
			seen.push(options);
			assert.equal(options.hostname, "93.184.216.34");
			assert.equal(options.agent, false);
			assert.equal(options.rejectUnauthorized, true);
			assert.equal(options.lookup, undefined);

			return httpsRequest({ ...options, hostname: "127.0.0.1", port: address.port, ca: cert }, callback);
		},
	});

	const limits = { methods: ["GET", "HEAD", "POST"], requestBytes: 262_144, responseBytes: 65_536, timeoutMs: 2_000 };

	try {
		const body = '{"exact":"bytes\\nπ"}';

		const response = await transport(
			new Request("https://transport.test/path?x=1", {
				method: "POST",
				headers: {
					host: "forged.test",
					"content-type": "application/json",
					"content-length": "999",
					"transfer-encoding": "chunked",
				},
				body,
			}),
			limits,
		);

		assert.deepEqual(await response.json(), {
			host: "transport.test",
			sni: "transport.test",
			path: "/path?x=1",
			method: "POST",
			body: Buffer.from(body).toString("base64"),
		});
		assert.equal(calls, 1);

		const untrusted = createPublicHttpsTransport({
			resolve: async () => [{ address: "93.184.216.34", family: 4 }],
			request: (options, callback) =>
				httpsRequest({ ...options, hostname: "127.0.0.1", port: address.port }, callback),
		});

		await assert.rejects(untrusted(new Request("https://transport.test/path"), limits));
		assert.equal(calls, 1);
		assert.equal(resolutions, 1);
		assert.equal(connections, 1);
		assert.equal(seen[0]?.servername, "transport.test");

		await assert.rejects(transport(new Request("https://wrong.test/path"), limits), {
			code: "ERR_TLS_CERT_ALTNAME_INVALID",
		});
		assert.equal(calls, 1);

		await assert.rejects(
			transport(new Request("https://transport.test/redirect"), limits),
			/public_https_redirect_forbidden/,
		);
		assert.equal(calls, 2);

		await assert.rejects(
			transport(new Request("https://transport.test/large"), { ...limits, responseBytes: 16 }),
			/public_https_response_too_large/,
		);
		const head = await transport(new Request("https://transport.test/path", { method: "HEAD" }), limits);
		assert.equal(await head.text(), "");
		assert.equal(head.headers.get("content-type"), "application/json");
		assert.equal(resolutions, connections);

		const connectionClosed = new Promise<void>((resolve) => {
			closedStall = resolve;
		});

		await assert.rejects(transport(new Request("https://transport.test/stall"), { ...limits, timeoutMs: 50 }));
		await connectionClosed;
		await assert.rejects(
			transport(new Request("https://transport.test/upgrade"), limits),
			/public_https_upgrade_forbidden/,
		);
		const unchanged = await transport(new Request("https://transport.test/not-modified"), limits);

		assert.equal(unchanged.status, 304);
		assert.equal(await unchanged.text(), "");
		assert.equal(unchanged.headers.get("etag"), '"synthetic"');
		await assert.rejects(
			transport(new Request("https://transport.test/invalid-status"), limits),
			/public_https_invalid_status/,
		);

		return {
			exactBytes: true,
			dnsPinned: true,
			hostAndSni: true,
			wrongCertificateRejected: true,
			redirectRejected: true,
			responseBounded: true,
			headBodyAbsent: true,
			deadlineClosedConnection: true,
			upgradeRejected: true,
			cacheValidationPreserved: true,
			untrustedCertificateRejected: true,
			invalidPeerStatusRejected: true,
			...(await probePublicHttpsFallback(cert, address.port, () => calls)),
		};
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}

if (import.meta.main) {
	const [, , key, certificate] = process.argv;

	if (!key || !certificate) throw new Error("Synthetic certificate paths required");

	console.log(JSON.stringify(await probePublicHttpsRuntime(key, certificate)));
}
