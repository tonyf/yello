import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createPublicHttpsTransport } from "./public-https";

/** Real TLS fixture maps an already-validated public IP onto a disposable local callback. */
export async function createWebhookFixture(receive: (request: Request) => Promise<Response>) {
	const directory = await mkdtemp(join(tmpdir(), "yello-webhook-tls-"));

	const keyPath = join(directory, "key.pem"),
		certificatePath = join(directory, "certificate.pem");

	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-days",
			"1",
			"-keyout",
			keyPath,
			"-out",
			certificatePath,
			"-subj",
			"/CN=receiver.test",
			"-addext",
			"subjectAltName=DNS:receiver.test",
		],
		{ stdio: "ignore" },
	);
	const certificate = await readFile(certificatePath);

	const server = createServer({ key: await readFile(keyPath), cert: certificate }, async (incoming, outgoing) => {
		const chunks: Buffer[] = [];

		for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
		const headers = new Headers();

		for (const [name, value] of Object.entries(incoming.headers))
			if (value) for (const entry of [value].flat()) headers.append(name, entry);

		try {
			const response = await receive(
				new Request(`https://receiver.test${incoming.url}`, {
					method: incoming.method,
					headers,
					body: Buffer.concat(chunks),
				}),
			);

			outgoing.writeHead(response.status, Object.fromEntries(response.headers));
			outgoing.end(Buffer.from(await response.arrayBuffer()));
		} catch {
			// Simulate a lost response after the callback has accepted its signed body.
			outgoing.destroy();
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const address = z.object({ port: z.number().int().positive() }).parse(server.address());
	let privateDns = false;
	let connections = 0;

	const transport = createPublicHttpsTransport({
		resolve: async () => [{ address: privateDns ? "127.0.0.1" : "93.184.216.34", family: 4 }],
		request: (options, callback) => {
			assert.equal(options.hostname, "93.184.216.34");
			assert.equal(options.rejectUnauthorized, true);
			assert.equal(options.servername, "receiver.test");
			connections++;

			return httpsRequest({ ...options, hostname: "127.0.0.1", port: address.port, ca: certificate }, callback);
		},
	});

	return {
		certificatePath,
		port: address.port,
		transport,
		rebind: (value: boolean) => {
			privateDns = value;
		},
		connections: () => connections,
		close: async () => {
			server.closeAllConnections();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			await rm(directory, { recursive: true, force: true });
		},
	};
}
