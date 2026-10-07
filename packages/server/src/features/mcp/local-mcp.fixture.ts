import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:https";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

/** Disposable TLS API and real Bun CLI process; model input and OAuth credentials never go into files or argv. */
export async function createLocalMcpProcess(
	resource: string,
	issuer: (apiOrigin: string) => string,
	backend: (request: Request) => Promise<Response>,
	privacy: { runtime: string; model: string; sha256: string; bytes: number },
	gatewayKey: string,
	managed = false,
) {
	const directory = await mkdtemp(join(tmpdir(), "yello-local-mcp-"));

	const key = join(directory, "key.pem"),
		certificate = join(directory, "certificate.pem");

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
			key,
			"-out",
			certificate,
			"-subj",
			"/CN=localhost",
			"-addext",
			"subjectAltName=DNS:localhost,IP:127.0.0.1",
		],
		{ stdio: "ignore" },
	);
	await mkdir(join(directory, "privacy"));
	await writeFile(
		join(directory, "privacy/settings.json"),
		JSON.stringify({
			version: 1,
			precision: "f16",
			runtimePath: privacy.runtime,
			modelPath: privacy.model,
			modelSha256: privacy.sha256,
			modelBytes: privacy.bytes,
		}),
		{ mode: 0o600 },
	);
	const gatewayKeyFile = join(directory, "gateway-key");
	await writeFile(gatewayKeyFile, gatewayKey, { mode: 0o600 });
	const received: Request[] = [];

	const api = createServer(
		{ key: await readFile(key), cert: await readFile(certificate) },
		async (incoming, outgoing) => {
			const chunks: Buffer[] = [];

			for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
			const headers = new Headers();

			for (const [name, value] of Object.entries(incoming.headers))
				if (value) for (const entry of [value].flat()) headers.append(name, entry);
			const body = incoming.method === "GET" || incoming.method === "HEAD" ? undefined : Buffer.concat(chunks);

			const request = new Request(`https://${incoming.headers.host}${incoming.url}`, {
				method: incoming.method,
				headers,
				body,
			});

			received.push(request.clone());

			try {
				const response = await backend(request);
				const responseHeaders: Record<string, string | string[]> = Object.fromEntries(response.headers);

				if (response.headers.getSetCookie().length) responseHeaders["set-cookie"] = response.headers.getSetCookie();
				outgoing.writeHead(response.status, responseHeaders);
				outgoing.end(Buffer.from(await response.arrayBuffer()));
			} catch {
				outgoing.writeHead(500);
				outgoing.end();
			}
		},
	);

	await new Promise<void>((resolve, reject) => {
		api.once("error", reject);
		api.listen(0, "127.0.0.1", resolve);
	});
	const apiPort = z.object({ port: z.number() }).parse(api.address()).port;
	const apiOrigin = `https://localhost:${apiPort}`;
	const reservation = createTcpServer();
	await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
	const port = z.object({ port: z.number() }).parse(reservation.address()).port;
	await new Promise<void>((resolve) => reservation.close(() => resolve()));
	const cli = resolve(import.meta.dirname, "../../../../cli");

	const child = spawn(
		"bun",
		managed
			? ["--no-env-file", "src/managed-mcp.ts"]
			: [
					"--no-env-file",
					"src/index.ts",
					"mcp-http",
					"--api",
					apiOrigin,
					"--resource",
					resource,
					"--issuer",
					issuer(apiOrigin),
					"--port",
					String(port),
					"--gateway-key-file",
					gatewayKeyFile,
				],
		{
			cwd: cli,
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				PATH: process.env.PATH,
				YELLO_CONFIG_DIR: directory,
				NODE_EXTRA_CA_CERTS: certificate,
				SENTRY_DSN: "",
				LC_ALL: "C",
				YELLO_MCP_API_URL: managed ? `${apiOrigin}/` : apiOrigin,
				YELLO_MCP_RESOURCE_URL: resource,
				YELLO_MCP_ISSUER_URL: issuer(apiOrigin),
				YELLO_MCP_LOCAL_GATEWAY_KEY: gatewayKey,
				YELLO_PRIVACY_RUNTIME: privacy.runtime,
				YELLO_PRIVACY_MODEL: privacy.model,
				PORT: String(port),
			},
		},
	);

	let diagnostics = "";
	child.stderr.on("data", (chunk: Buffer) => {
		diagnostics = (diagnostics + chunk.toString()).slice(-16_384);
	});
	child.stdout.on("data", (chunk: Buffer) => {
		diagnostics = (diagnostics + chunk.toString()).slice(-16_384);
	});
	const exited = new Promise<void>((resolve) => child.once("close", () => resolve()));

	const close = async () => {
		child.kill("SIGTERM");
		const force = setTimeout(() => child.kill("SIGKILL"), 2_000);
		await exited;
		clearTimeout(force);
		api.closeAllConnections();
		await new Promise<void>((resolve) => api.close(() => resolve()));
		await rm(directory, { recursive: true, force: true });
	};

	try {
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(
				() => reject(new Error(`Local MCP startup timeout: ${diagnostics}`)),
				managed ? 60_000 : 10_000,
			);

			const listening = () => {
				if (diagnostics.includes(managed ? "Managed MCP gateway ready" : "Yello local MCP listening")) {
					clearTimeout(timer);
					resolve();
				}
			};

			child.stdout.on("data", listening);
			child.stderr.on("data", listening);
			child.once("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.once("exit", () => {
				clearTimeout(timer);
				reject(new Error(`Local MCP startup failed: ${diagnostics}`));
			});
		});
	} catch (error) {
		await close();
		throw error;
	}

	return {
		apiOrigin,
		privateOrigin: `http://127.0.0.1:${port}`,
		certificatePath: certificate,
		received,
		close,
		request: (init: RequestInit) =>
			new Promise<Response>((resolve, reject) => {
				const request = httpRequest(
					{
						hostname: "127.0.0.1",
						port,
						path: new URL(resource).pathname,
						method: init.method,
						headers: { ...Object.fromEntries(new Headers(init.headers)), host: new URL(resource).host },
					},
					(incoming) => {
						const chunks: Buffer[] = [];
						incoming.on("data", (chunk: Buffer) => chunks.push(chunk));
						incoming.once("end", () =>
							resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode })),
						);
						incoming.once("error", reject);
					},
				);

				request.once("error", reject);
				request.setTimeout(60_000, () => request.destroy(new Error("Local MCP request timeout")));
				request.end(z.string().optional().parse(init.body));
			}),
	};
}
