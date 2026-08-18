#!/usr/bin/env bun

type Surface = "cli" | "tui";

const API_ROUTE_NAME = "api.yello.dev";
const BACKEND_SCRIPT = "dev:backend";
const STACK_READY_TIMEOUT_MS = 30_000;
const STACK_READY_POLL_MS = 500;
const PORTLESS_CA_PATH = `${process.env.PORTLESS_STATE_DIR ?? `${process.env.HOME}/.portless`}/ca.pem`;

const [surface, separator, ...rest] = Bun.argv.slice(2);
const surfaceArgs = separator === "--" ? rest : [separator, ...rest].filter(Boolean);

let startedStack: Bun.Subprocess | undefined;
let cleaningUp = false;

async function main() {
	if (surface !== "cli" && surface !== "tui") {
		throw new Error("Usage: bun run scripts/dev-surface.ts <cli|tui> -- [args...]");
	}

	const serverUrl = process.env.YELLO_SERVER_URL?.trim()
		? normalizeServerUrl(process.env.YELLO_SERVER_URL)
		: await getOrStartPortlessServerUrl();

	const exitCode = await runSurface(surface, serverUrl, surfaceArgs);
	await cleanup();
	process.exit(exitCode);
}

async function getPortlessUrl(name: string) {
	const result = Bun.spawn(["portless", "get", name], {
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, exitCode] = await Promise.all([new Response(result.stdout).text(), result.exited]);
	const url = stdout.trim();
	if (exitCode !== 0 || !url) return null;
	return url;
}

async function getOrStartPortlessServerUrl() {
	const existingServerUrl = await getActivePortlessUrl(API_ROUTE_NAME);
	return existingServerUrl ?? (await startBackendAndGetServerUrl());
}

function normalizeServerUrl(url: string) {
	try {
		return new URL(url).toString().replace(/\/$/, "");
	} catch {
		return url.replace(/\/$/, "");
	}
}

async function getActivePortlessUrl(name: string) {
	// `portless get` applies the git-worktree branch prefix, so this resolves to
	// the hostname owned by THIS checkout (e.g. `my-branch.api.yello.dev`).
	const url = await getPortlessUrl(name);
	if (!url) return null;

	if (!(await isRouteRegistered(url))) return null;

	for (const candidate of getApiUrlCandidates(url)) {
		if (await isApiUrlReady(candidate)) return candidate;
	}

	return null;
}

/** Whether the effective URL's exact hostname is registered with the proxy. */
async function isRouteRegistered(url: string) {
	let hostname: string;
	try {
		hostname = new URL(url).hostname;
	} catch {
		return false;
	}

	const list = Bun.spawn(["portless", "list"], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, exitCode] = await Promise.all([new Response(list.stdout).text(), list.exited]);
	if (exitCode !== 0) return false;

	// Match whole hostnames from listed URLs; a substring check would match
	// another worktree's `<branch>.api.yello.dev` route.
	return stdout.split(/\s+/).some((token) => {
		try {
			return new URL(token).hostname === hostname;
		} catch {
			return false;
		}
	});
}

function getApiUrlCandidates(url: string) {
	try {
		const parsed = new URL(url);
		const candidates = [];
		if (parsed.protocol === "https:" && parsed.hostname.endsWith(".localhost")) {
			candidates.push(`https://${parsed.hostname}`);
		}
		candidates.push(url);
		return [...new Set(candidates)];
	} catch {
		return [url];
	}
}

async function isApiUrlReady(url: string) {
	try {
		const res = await fetch(`${url}/api/health`, {
			tls: { rejectUnauthorized: false },
		} as RequestInit & { tls: { rejectUnauthorized: boolean } });
		return res.ok;
	} catch {
		return false;
	}
}

const PROXY_HELP = [
	"The Portless proxy is not running.",
	"Recommended (one-time, survives reboots):",
	"  sudo portless service install",
	"One-off alternatives:",
	"  sudo portless proxy start --https            # standard URLs (no port suffix)",
	"  portless proxy start --port 1355 --https     # no sudo, URLs include :1355",
	"Then re-run this command.",
].join("\n");

async function startBackendAndGetServerUrl() {
	startedStack = Bun.spawn(["bun", "run", `${import.meta.dir}/dev-stack.ts`, BACKEND_SCRIPT], {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const stackOutput = captureTail(startedStack);

	const startedAt = Date.now();
	while (Date.now() - startedAt < STACK_READY_TIMEOUT_MS) {
		if (await hasExited(startedStack)) {
			const output = stackOutput.text();
			if (output.includes("Proxy is not running")) {
				throw new Error(PROXY_HELP);
			}
			throw new Error(
				`Portless ${BACKEND_SCRIPT} stack exited before the API route became available.\n--- stack output ---\n${output}`,
			);
		}

		const url = await getActivePortlessUrl(API_ROUTE_NAME);
		if (url) return url;
		await Bun.sleep(STACK_READY_POLL_MS);
	}

	throw new Error(
		`Timed out waiting for ${API_ROUTE_NAME} from portless.\n--- stack output ---\n${stackOutput.text()}`,
	);
}

/** Buffer the tail of a subprocess's combined output for error reporting. */
function captureTail(proc: Bun.Subprocess, maxChars = 4_000) {
	let buffer = "";
	const append = (chunk: string) => {
		buffer = (buffer + chunk).slice(-maxChars);
	};
	const drain = async (stream: unknown) => {
		if (!(stream instanceof ReadableStream)) return;
		const decoder = new TextDecoder();
		for await (const chunk of stream as ReadableStream<Uint8Array>) {
			append(decoder.decode(chunk, { stream: true }));
		}
	};
	void drain(proc.stdout);
	void drain(proc.stderr);
	return { text: () => buffer.trim() || "(no output captured)" };
}

async function hasExited(process: Bun.Subprocess) {
	return await Promise.race([process.exited.then(() => true), Bun.sleep(0).then(() => false)]);
}

async function runSurface(surface: Surface, serverUrl: string, args: string[]) {
	// --silent keeps the inner script frame from echoing its command and printing
	// its own "error: script exited" line on failure; the exit code still flows.
	const command =
		surface === "cli"
			? ["bun", "run", "--silent", "--cwd", "packages/cli", "dev", "--", ...args]
			: ["bun", "run", "--silent", "--cwd", "packages/tui", "dev"];
	const env = {
		...process.env,
		YELLO_SERVER_URL: serverUrl,
		...(serverUrl.startsWith("https://") &&
		!process.env.NODE_EXTRA_CA_CERTS &&
		(await Bun.file(PORTLESS_CA_PATH).exists())
			? { NODE_EXTRA_CA_CERTS: PORTLESS_CA_PATH }
			: {}),
	};

	const child = Bun.spawn(command, {
		stdin: "inherit",
		stdout: "inherit",
		stderr: "inherit",
		env,
	});

	return await child.exited;
}

async function cleanup() {
	if (!startedStack || cleaningUp) return;
	cleaningUp = true;

	startedStack.kill("SIGINT");
	const exited = await Promise.race([startedStack.exited.then(() => true), Bun.sleep(5_000).then(() => false)]);
	if (!exited) startedStack.kill("SIGTERM");
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => {
		void cleanup().finally(() => process.exit(130));
	});
}

main().catch(async (error) => {
	await cleanup();
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
});
