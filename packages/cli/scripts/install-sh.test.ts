import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repositoryRoot = resolve(import.meta.dir, "../../..");

const installerPath = join(repositoryRoot, "packages", "web", "public", "install.sh");

const cleanup: Array<() => void> = [];

afterEach(() => {
	while (cleanup.length) cleanup.pop()?.();
});

function fixtureDir(prefix: string): string {
	const path = mkdtempSync(join(tmpdir(), prefix));
	cleanup.push(() => rmSync(path, { recursive: true, force: true }));

	return path;
}

function currentTarget(): string {
	const arch = process.arch === "arm64" ? "arm64" : "x64";

	return process.platform === "darwin" ? `darwin-${arch}` : `linux-${arch}-glibc`;
}

async function runInstaller(home: string, baseUrl: string, ...args: string[]) {
	const proc = Bun.spawn(["/bin/sh", installerPath, ...args], {
		env: {
			...process.env,
			HOME: home,
			SHELL: "/bin/sh",
			YELLO_DOWNLOAD_BASE_URL: `${baseUrl}/cli`,
		},
		stdout: "pipe",
		stderr: "pipe",
	});

	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);

	return { stdout, stderr, exitCode };
}

describe.skipIf(process.platform === "win32")("install.sh", () => {
	test("installs idempotently, activates upgrades, and preserves user state on uninstall", async () => {
		const version = "1.2.3";
		const target = currentTarget();
		const fixture = fixtureDir("yello-installer-fixture-");
		const home = fixtureDir("yello-installer-home-");
		const payloadDir = join(fixture, "payload");
		mkdirSync(payloadDir, { recursive: true });

		for (const releaseVersion of [version, "1.2.4"]) {
			const releaseDir = join(fixture, "cli", "releases", releaseVersion);
			const artifact = `yello-v${releaseVersion}-${target}.tar.gz`;
			mkdirSync(releaseDir, { recursive: true });
			writeFileSync(
				join(payloadDir, "yello"),
				`#!/bin/sh\nif [ "\${1:-}" = "--version" ]; then printf '${releaseVersion}\\n'; exit 0; fi\nexit 0\n`,
			);
			chmodSync(join(payloadDir, "yello"), 0o755);
			writeFileSync(join(payloadDir, "LICENSE"), "test license\n");
			mkdirSync(join(payloadDir, "privacy", "licenses"), { recursive: true });
			writeFileSync(join(payloadDir, "privacy", "yello-privacy"), `#!/bin/sh\nprintf '${releaseVersion}\\n'\n`, {
				mode: 0o755,
			});
			writeFileSync(join(payloadDir, "privacy", "licenses", "MIT.txt"), "runtime license");
			const notificationBundle = join(payloadDir, "notifications", "Yello.app", "Contents", "MacOS");
			mkdirSync(notificationBundle, { recursive: true });
			writeFileSync(join(notificationBundle, "terminal-notifier"), `#!/bin/sh\nprintf '${releaseVersion}\\n'\n`, {
				mode: 0o755,
			});
			mkdirSync(join(payloadDir, "notifications", "licenses"), { recursive: true });
			writeFileSync(join(payloadDir, "notifications", "licenses", "MIT.txt"), "notification license");

			const tar = Bun.spawnSync(
				["tar", "-czf", join(releaseDir, artifact), "yello", "LICENSE", "privacy", "notifications"],
				{ cwd: payloadDir },
			);

			expect(tar.exitCode).toBe(0);

			const digest = new Bun.CryptoHasher("sha256")
				.update(await Bun.file(join(releaseDir, artifact)).arrayBuffer())
				.digest("hex");

			writeFileSync(join(releaseDir, "SHA256SUMS"), `${digest}  ${artifact}\n`);
		}

		writeFileSync(join(fixture, "cli", "latest"), `${version}\n`);

		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const path = join(fixture, new URL(request.url).pathname.slice(1));
				const file = Bun.file(path);

				return (await file.exists()) ? new Response(file) : new Response("not found", { status: 404 });
			},
		});

		cleanup.push(() => server.stop(true));
		const baseUrl = `http://127.0.0.1:${server.port}`;

		const first = await runInstaller(home, baseUrl, "--quiet");
		expect(first.exitCode).toBe(0);
		expect(first.stderr).not.toContain("not code-signed or notarized");
		const second = await runInstaller(home, baseUrl, "--quiet", "--print-version");
		expect(second).toMatchObject({ exitCode: 0, stdout: `${version}\n` });
		const profile = readFileSync(join(home, ".profile"), "utf8");
		expect(profile.match(/# >>> Yello installer >>>/g)).toHaveLength(1);
		expect(existsSync(join(home, ".local", "bin", "yello"))).toBe(true);
		writeFileSync(join(fixture, "cli", "latest"), "1.2.4\n");
		const upgrade = await runInstaller(home, baseUrl, "--quiet", "--print-version");
		expect(upgrade).toMatchObject({ exitCode: 0, stdout: "1.2.4\n" });
		const active = Bun.spawnSync([join(home, ".local", "bin", "yello"), "--version"]);
		expect(active.exitCode).toBe(0);
		expect(active.stdout.toString().trim()).toBe("1.2.4");
		const helper = join(home, ".local", "share", "yello", "current", "privacy", "yello-privacy");
		expect(Bun.spawnSync([helper]).stdout.toString().trim()).toBe("1.2.4");
		expect(readFileSync(join(helper, "..", "licenses", "MIT.txt"), "utf8")).toBe("runtime license");
		const notifications = join(home, ".local", "share", "yello", "current", "notifications");
		const notificationHelper = join(notifications, "Yello.app", "Contents", "MacOS", "terminal-notifier");
		expect(Bun.spawnSync([notificationHelper]).stdout.toString().trim()).toBe("1.2.4");
		expect(readFileSync(join(notifications, "licenses", "MIT.txt"), "utf8")).toBe("notification license");

		const configDir = join(home, ".config", "yello");
		mkdirSync(configDir, { recursive: true });
		writeFileSync(join(configDir, "keep"), "credentials remain");
		const uninstall = await runInstaller(home, baseUrl, "--uninstall", "--quiet");
		expect(uninstall.exitCode).toBe(0);
		expect(existsSync(join(home, ".local", "share", "yello"))).toBe(false);
		expect(existsSync(join(configDir, "keep"))).toBe(true);
		expect(readFileSync(join(home, ".profile"), "utf8")).not.toContain("Yello installer");
	});

	test("rejects a checksum mismatch without activating a release", async () => {
		const version = "1.2.3";
		const target = currentTarget();
		const artifact = `yello-v${version}-${target}.tar.gz`;
		const fixture = fixtureDir("yello-installer-bad-checksum-");
		const home = fixtureDir("yello-installer-home-");
		const releaseDir = join(fixture, "cli", "releases", version);
		mkdirSync(releaseDir, { recursive: true });
		writeFileSync(join(fixture, "cli", "latest"), `${version}\n`);
		writeFileSync(join(releaseDir, artifact), "not an archive");
		writeFileSync(join(releaseDir, "SHA256SUMS"), `${"0".repeat(64)}  ${artifact}\n`);

		const server = Bun.serve({
			port: 0,
			async fetch(request) {
				const file = Bun.file(join(fixture, new URL(request.url).pathname.slice(1)));

				return (await file.exists()) ? new Response(file) : new Response("not found", { status: 404 });
			},
		});

		cleanup.push(() => server.stop(true));

		const result = await runInstaller(home, `http://127.0.0.1:${server.port}`, "--quiet");
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("Checksum verification failed");
		expect(existsSync(join(home, ".local", "bin", "yello"))).toBe(false);
	});
});
