import { type ChildProcess, spawn } from "node:child_process";
import {
	chmodSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import { CliError } from "@/lib/json-output";
import { waitForDelivery } from "@/lib/service/delivery";
import { DeliveryStore } from "@/lib/service/store";
import { CLI_DISTRIBUTION } from "@/lib/version";

export function serviceDirectory() {
	const path = join(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"), "service");
	mkdirSync(path, { recursive: true, mode: 0o700 });
	chmodSync(path, 0o700);
	return path;
}
export function cliInvocation(): [string, ...string[]] {
	return CLI_DISTRIBUTION === "standalone" ? [process.execPath] : [process.execPath, resolve(process.argv[1] ?? "")];
}
function socketPath() {
	return join(serviceDirectory(), "control.sock");
}
export async function serviceRequest(path = "/health", method = "GET") {
	try {
		const response = await fetch(`http://localhost${path}`, {
			unix: socketPath(),
			method,
			signal: AbortSignal.timeout(1500),
		});
		if (!response.ok) throw new Error("Service request failed");
		return (await response.json()) as { running: boolean; pid: number; workers: string[] };
	} catch {
		return null;
	}
}
export async function startService(
	options: { request?: typeof serviceRequest; checkInstallation?: () => Promise<void> } = {},
) {
	await (options.checkInstallation ?? checkCurrentInstallation)();
	const request = options.request ?? serviceRequest;
	const current = await request();
	if (current) return current;
	if (!(await startInstalledService())) spawnDetachedService();
	for (let attempt = 0; attempt < 50; attempt++) {
		await Bun.sleep(100);
		const result = await request();
		if (result) return result;
	}
	throw new CliError(
		"Yello service did not start. Inspect the service log in your Yello config directory.",
		"service_start_failed",
	);
}
function spawnDetachedService() {
	const logPath = join(serviceDirectory(), "service.log");
	if (existsSync(logPath) && statSync(logPath).size > 1024 * 1024) renameSync(logPath, `${logPath}.1`);
	const log = openSync(logPath, "a", 0o600);
	try {
		const child = spawn(cliInvocation()[0], [...cliInvocation().slice(1), "service", "run"], {
			detached: true,
			stdio: ["ignore", log, log],
			env: { ...process.env, YELLO_CONFIG_DIR: configDirectory() },
			cwd: homedir(),
		});
		child.on("error", () => {});
		child.unref();
	} finally {
		closeSync(log);
	}
}
function configDirectory() {
	return resolve(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"));
}
function installationPath(os: string) {
	return os === "darwin"
		? join(homedir(), "Library", "LaunchAgents", "sh.yello.service.plist")
		: join(homedir(), ".config", "systemd", "user", "yello.service");
}
async function checkCurrentInstallation() {
	const os = platform();
	if (!["darwin", "linux"].includes(os)) return;
	const path = installationPath(os);
	if (existsSync(path))
		await assertInstallationMatches(
			path,
			installManifest(os, [...cliInvocation(), "service", "run"], configDirectory()),
		);
}
async function startInstalledService() {
	const os = platform();
	if (!["darwin", "linux"].includes(os)) return false;
	const path = installationPath(os);
	if (!existsSync(path)) return false;
	const expected = installManifest(os, [...cliInvocation(), "service", "run"], configDirectory());
	await assertInstallationMatches(path, expected);
	if (os === "darwin") {
		const domain = `gui/${process.getuid?.()}`;
		const loaded = Bun.spawn(["launchctl", "print", `${domain}/sh.yello.service`], {
			stdout: "ignore",
			stderr: "ignore",
		});
		if ((await loaded.exited) === 0) await manager(["launchctl", "kickstart", `${domain}/sh.yello.service`]);
		else await manager(["launchctl", "bootstrap", domain, path]);
	} else await manager(["systemctl", "--user", "start", "yello.service"]);
	return true;
}

export async function stopService(
	options: { request?: typeof serviceRequest; stopInstalled?: () => Promise<void>; isRunning?: () => boolean } = {},
) {
	const request = options.request ?? serviceRequest;
	const stopInstalled = options.stopInstalled ?? stopInstalledService;
	const isRunning = options.isRunning ?? daemonLeaseActive;
	// The manager remains authoritative when a damaged/missing control socket
	// makes a running installed service unreachable.
	if (!(await request()) || !(await request("/stop", "POST"))) {
		await stopInstalled();
		if (isRunning())
			throw new CliError(
				"Cannot confirm service shutdown: its control request failed and its daemon lease is still active. It may still deliver events. Stop the original service run process, then retry.",
				"service_stop_unconfirmed",
			);
		return { running: false };
	}
	for (let attempt = 0; attempt < 100; attempt++) {
		await Bun.sleep(100);
		if (!(await request())) {
			await stopInstalled();
			if (!isRunning()) return { running: false };
		}
	}
	await stopInstalled();
	if (!(await request()) && !isRunning()) return { running: false };
	throw new CliError("The service is still stopping; inspect service status.", "service_stop_timeout");
}

function daemonLeaseActive() {
	const store = new DeliveryStore();
	try {
		return store.isLeaseActive("service-daemon");
	} finally {
		store.close();
	}
}

export async function assertInstallationMatches(path: string, expected: string) {
	if ((await Bun.file(path).text()) !== expected)
		throw new CliError(
			"An existing Yello service installation uses different settings. Uninstall it before starting this executable.",
			"service_install_exists",
		);
}

async function stopInstalledService() {
	const os = platform();
	if (!["darwin", "linux"].includes(os)) return;
	const path = installationPath(os);
	if (!existsSync(path)) return;
	await assertInstallationMatches(
		path,
		installManifest(os, [...cliInvocation(), "service", "run"], configDirectory()),
	);
	await unloadService(os, false);
}

async function unloadService(os: string, disable: boolean) {
	if (os === "darwin") {
		const domain = `gui/${process.getuid?.()}/sh.yello.service`;
		const loaded = Bun.spawn(["launchctl", "print", domain], { stdout: "ignore", stderr: "ignore" });
		if ((await loaded.exited) === 0) await manager(["launchctl", "bootout", domain]);
	} else await manager(["systemctl", "--user", ...(disable ? ["disable", "--now"] : ["stop"]), "yello.service"]);
}

export async function waitForServiceHealth(request: typeof serviceRequest = serviceRequest, attempts = 50) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		const result = await request();
		if (result?.running) return result;
		if (attempt + 1 < attempts) await Bun.sleep(100);
	}
	throw new CliError(
		"Yello service did not become healthy. Inspect the service log in your Yello config directory.",
		"service_start_failed",
	);
}

/** Each worker owns its environment and credentials; the daemon never multiplexes identities in-process. */
export async function runService() {
	const store = new DeliveryStore();
	const release = store.leaseKey("service-daemon");
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	const workers = new Map<string, ChildProcess>();
	const retryAt = new Map<string, number>();
	const socket = socketPath();
	let server: ReturnType<typeof Bun.serve> | undefined;
	try {
		removeSocket(socket);
		server = Bun.serve({
			unix: socket,
			fetch(request) {
				const path = new URL(request.url).pathname;
				if (path === "/stop" && request.method === "POST") {
					setTimeout(stop, 10);
					return Response.json({ running: false });
				}
				if (path === "/health" && request.method === "GET")
					return Response.json({
						running: true,
						pid: process.pid,
						workers: [...workers.keys()],
						invalidRoutes: store.invalidBindings(),
					});
				return new Response("Not found", { status: 404 });
			},
		});
		chmodSync(socket, 0o600);
		while (!controller.signal.aborted) {
			const routes = store.list();
			for (const [name, child] of workers)
				if (!routes.some((row) => row.config.name === name && row.config.enabled)) child.kill("SIGTERM");
			for (const { config } of routes) {
				if (!config.enabled || workers.has(config.name) || (retryAt.get(config.name) ?? 0) > Date.now()) continue;
				const child = spawn(cliInvocation()[0], [...cliInvocation().slice(1), "service", "worker", config.name], {
					stdio: ["ignore", "ignore", "ignore", "ipc"],
					env: { ...process.env, YELLO_CONFIG_DIR: configDirectory() },
					cwd: homedir(),
				});
				workers.set(config.name, child);
				const ended = () => {
					if (workers.get(config.name) === child) workers.delete(config.name);
					retryAt.set(config.name, Date.now() + 30_000);
				};
				child.once("error", ended);
				child.once("exit", ended);
			}
			await waitForDelivery(1000, controller.signal);
		}
	} finally {
		for (const child of workers.values()) child.kill("SIGTERM");
		await Promise.all(
			[...workers.values()].map(
				(child) =>
					new Promise<void>((done) => {
						const timer = setTimeout(() => {
							child.kill("SIGKILL");
							done();
						}, 3000);
						child.once("exit", () => {
							clearTimeout(timer);
							done();
						});
					}),
			),
		);
		await server?.stop(true);
		removeSocket(socket);
		release();
		store.close();
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
	}
}

function xml(value: string) {
	return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function unitQuote(value: string) {
	return `"${value.replaceAll("%", "%%").replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n")}"`;
}
function unitOutputPath(value: string) {
	if (/[\r\n]/.test(value)) throw new CliError("Service log paths cannot contain newlines.", "invalid_arguments");
	// StandardOutput parses a literal path after append:, rather than a quoted argument list.
	return value.replaceAll("%", "%%");
}
export function installManifest(os: string, args: string[], directory: string) {
	const logPath = join(directory, "service", "service.log");
	if (os === "darwin")
		return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>sh.yello.service</string><key>ProgramArguments</key><array>${args.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array><key>EnvironmentVariables</key><dict><key>YELLO_CONFIG_DIR</key><string>${xml(directory)}</string></dict><key>StandardOutPath</key><string>${xml(logPath)}</string><key>StandardErrorPath</key><string>${xml(logPath)}</string><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict></dict></plist>\n`;
	if (os === "linux")
		return `[Unit]\nDescription=Yello event delivery service\n[Service]\nExecStart=${args.map((arg) => unitQuote(arg.replaceAll("$", "$$"))).join(" ")}\nEnvironment=${unitQuote(`YELLO_CONFIG_DIR=${directory}`)}\nStandardOutput=append:${unitOutputPath(logPath)}\nStandardError=append:${unitOutputPath(logPath)}\nRestart=on-failure\nRestartSec=5\n[Install]\nWantedBy=default.target\n`;
	throw new CliError(
		"Service installation supports macOS and Linux. Use service run on other systems.",
		"service_platform_unsupported",
	);
}
async function manager(args: string[]) {
	const child = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
	const code = await child.exited;
	if (code !== 0)
		throw new CliError(
			"The user service manager could not complete setup. Check your login session's launchctl or systemctl access.",
			"service_install_failed",
		);
}
export async function installService() {
	serviceDirectory();
	const os = platform();
	const directory = resolve(process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello"));
	const manifest = installManifest(os, [...cliInvocation(), "service", "run"], directory);
	const destination =
		os === "darwin"
			? join(homedir(), "Library", "LaunchAgents", "sh.yello.service.plist")
			: join(homedir(), ".config", "systemd", "user", "yello.service");
	await installServiceManifest(
		destination,
		manifest,
		async () => {
			await configureService(os, destination);
			await waitForServiceHealth();
		},
		() => unloadService(os, true),
	);
	return { installed: true, path: destination };
}

export async function installServiceManifest(
	destination: string,
	manifest: string,
	setup: () => Promise<void>,
	rollback?: () => Promise<void>,
) {
	mkdirSync(resolve(destination, ".."), { recursive: true });
	const existed = existsSync(destination);
	if (existed && (await Bun.file(destination).text()) !== manifest)
		throw new CliError(
			"An existing Yello service installation uses different settings. Uninstall it before installing this executable.",
			"service_install_exists",
		);
	if (!existed) writeFileSync(destination, manifest, { mode: 0o600, flag: "wx" });
	try {
		await setup();
	} catch (error) {
		const cleanupErrors: unknown[] = [];
		try {
			if (!existed && rollback) await rollback();
		} catch (failure) {
			cleanupErrors.push(failure);
		}
		try {
			if (!existed) await removeMatchingManifest(destination, manifest);
		} catch (failure) {
			cleanupErrors.push(failure);
		}
		if (cleanupErrors.length) {
			const errors = [error, ...cleanupErrors];
			throw new AggregateError(errors, `Service setup and cleanup failed: ${errors.map(errorMessage).join("; ")}`);
		}
		throw error;
	}
}

async function configureService(os: string, destination: string) {
	await stopService({ stopInstalled: async () => {} });
	if (os === "darwin") {
		const domain = `gui/${process.getuid?.()}`;
		const loaded = Bun.spawn(["launchctl", "print", `${domain}/sh.yello.service`], {
			stdout: "ignore",
			stderr: "ignore",
		});
		if ((await loaded.exited) === 0) await manager(["launchctl", "bootout", `${domain}/sh.yello.service`]);
		await manager(["launchctl", "bootstrap", domain, destination]);
	} else {
		await manager(["systemctl", "--user", "daemon-reload"]);
		await manager(["systemctl", "--user", "stop", "yello.service"]);
		await manager(["systemctl", "--user", "enable", "--now", "yello.service"]);
	}
}
export async function uninstallService() {
	const os = platform();
	if (!["darwin", "linux"].includes(os))
		throw new CliError("Unsupported service manager.", "service_platform_unsupported");
	const path =
		os === "darwin"
			? join(homedir(), "Library", "LaunchAgents", "sh.yello.service.plist")
			: join(homedir(), ".config", "systemd", "user", "yello.service");
	await stopService({ stopInstalled: async () => {} });
	if (existsSync(path)) {
		if (os === "darwin") {
			const domain = `gui/${process.getuid?.()}/sh.yello.service`;
			const loaded = Bun.spawn(["launchctl", "print", domain], { stdout: "ignore", stderr: "ignore" });
			if ((await loaded.exited) === 0) await manager(["launchctl", "bootout", domain]);
		} else await manager(["systemctl", "--user", "disable", "--now", "yello.service"]);
		unlinkSync(path);
		if (os === "linux") await manager(["systemctl", "--user", "daemon-reload"]);
	}
	return { installed: false };
}

function removeSocket(socket: string) {
	if (existsSync(socket)) unlinkSync(socket);
}

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

async function removeMatchingManifest(path: string, manifest: string) {
	if (existsSync(path) && (await Bun.file(path).text()) === manifest) unlinkSync(path);
}
