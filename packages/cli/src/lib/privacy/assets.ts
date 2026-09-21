import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { cliCommand } from "@/lib/current-cli";
import { CliError } from "@/lib/json-output";
import { configDirectory } from "@/lib/paths";
import { acquireProcessLease } from "@/lib/process-lease";
import { CLI_DISTRIBUTION, CLI_VERSION } from "@/lib/version";
import { downloadVerified, makeExecutable, verifyFile } from "./download";
import { PRIVACY_MODELS, PRIVACY_RUNTIME_VERSION, type PrivacyPrecision, privacyRuntimeName } from "./manifest";
import { privacyTarget } from "./platform";
import { PrivacyWorker } from "./worker";

const Settings = z.object({
	version: z.literal(1),
	precision: z.enum(["f16", "q8"]),
	modelPath: z.string(),
	modelSha256: z.string(),
	modelBytes: z.number().int().positive(),
	runtimePath: z.string().optional(),
});

export type PrivacySettings = z.infer<typeof Settings>;

export function privacyDirectory() {
	return join(configDirectory(), "privacy");
}

function settingsPath() {
	return join(privacyDirectory(), "settings.json");
}

export async function readPrivacySettings() {
	if (!existsSync(settingsPath())) return undefined;
	let value: unknown;

	try {
		value = JSON.parse(await readFile(settingsPath(), "utf8"));
	} catch {
		throw new CliError(
			`Privacy configuration is invalid. Run ${cliCommand(["privacy", "setup"])} again.`,
			"privacy_not_ready",
		);
	}

	const settings = Settings.safeParse(value);

	if (!settings.success)
		throw new CliError(
			`Privacy configuration is invalid. Run ${cliCommand(["privacy", "setup"])} again.`,
			"privacy_not_ready",
		);
	const model = PRIVACY_MODELS[settings.data.precision];

	if (settings.data.modelSha256 !== model.sha256 || settings.data.modelBytes !== model.bytes)
		throw new CliError(
			`Privacy model version changed. Run ${cliCommand(["privacy", "setup"])} again.`,
			"privacy_not_ready",
		);

	return settings.data;
}

function cachedRuntimeDirectory() {
	return join(privacyDirectory(), "runtimes", CLI_VERSION, privacyTarget());
}

export async function findPrivacyRuntime(override?: string) {
	if (override) return resolve(override);

	if (CLI_DISTRIBUTION === "npm") return join(cachedRuntimeDirectory(), privacyRuntimeName());

	const directory =
		CLI_DISTRIBUTION === "source"
			? resolve(import.meta.dir, "../../../dist/privacy", privacyTarget())
			: join(dirname(realpathSync(process.execPath)), "privacy");

	const bundled = join(directory, privacyRuntimeName());

	return (await runtimeReady(bundled)) ? bundled : join(cachedRuntimeDirectory(), privacyRuntimeName());
}

export async function runtimeReady(path: string) {
	if (!existsSync(path)) return false;

	try {
		const proc = Bun.spawn([path, "--version"], { stdout: "pipe", stderr: "ignore", timeout: 5_000 });
		const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);

		return code === 0 && text.trim() === PRIVACY_RUNTIME_VERSION;
	} catch {
		return false;
	}
}

async function fetchRuntimeChecksum(base: string, artifact: string) {
	try {
		const response = await fetch(`${base}/SHA256SUMS`, { signal: AbortSignal.timeout(30_000) });

		if (!response.ok) throw new Error("missing release");
		const lines = (await response.text()).split("\n");
		const entry = lines.map((line) => line.trim().split(/\s+/)).find((parts) => parts[1] === artifact);
		const hash = entry?.[0];

		if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) throw new Error("missing checksum");

		return hash.toLowerCase();
	} catch {
		throw new CliError(
			"Could not find the privacy runtime for this CLI release. Update Yello or provide --runtime.",
			"privacy_runtime_unavailable",
		);
	}
}

async function extractRuntime(archive: string, directory: string) {
	const command =
		process.platform === "win32"
			? [
					"powershell.exe",
					"-NoProfile",
					"-Command",
					"Expand-Archive -LiteralPath $env:YELLO_PRIVACY_ARCHIVE -DestinationPath $env:YELLO_PRIVACY_EXTRACT",
				]
			: ["tar", "-xzf", archive, "-C", directory];

	const proc = Bun.spawn(command, {
		env: { ...process.env, YELLO_PRIVACY_ARCHIVE: archive, YELLO_PRIVACY_EXTRACT: directory },
		stdout: "ignore",
		stderr: "ignore",
		timeout: 60_000,
	});

	if ((await proc.exited) !== 0)
		throw new CliError("Could not extract the privacy runtime.", "privacy_runtime_unavailable");
}

async function installRuntime() {
	const target = privacyTarget();
	const extension = process.platform === "win32" ? "zip" : "tar.gz";
	const artifact = `yello-privacy-v${CLI_VERSION}-${target}.${extension}`;
	const downloadBase = (process.env.YELLO_DOWNLOAD_BASE_URL ?? "https://downloads.yello.sh/cli").replace(/\/+$/, "");
	const base = `${downloadBase}/releases/${CLI_VERSION}`;
	const checksum = await fetchRuntimeChecksum(base, artifact);
	const destination = cachedRuntimeDirectory();
	const stage = `${destination}.${crypto.randomUUID()}.staging`;
	const archive = `${stage}.${extension}`;
	await mkdir(stage, { recursive: true, mode: 0o700 });

	try {
		await downloadVerified(`${base}/${artifact}`, archive, checksum, 128 * 1024 * 1024);
		await extractRuntime(archive, stage);
		await makeExecutable(join(stage, privacyRuntimeName()));

		if (!(await runtimeReady(join(stage, privacyRuntimeName()))))
			throw new CliError("The downloaded privacy runtime could not run.", "privacy_runtime_unavailable");
		await rm(destination, { recursive: true, force: true });
		await rename(stage, destination);
	} finally {
		await rm(archive, { force: true });
		await rm(stage, { recursive: true, force: true });
	}

	return join(destination, privacyRuntimeName());
}

export async function privacyStatus(verify = false) {
	const settings = await readPrivacySettings();
	const runtimePath = await findPrivacyRuntime(settings?.runtimePath);
	const runtimeAvailable = await runtimeReady(runtimePath);
	let modelAvailable = false;

	if (settings) {
		const info = await stat(settings.modelPath).catch(() => undefined);
		modelAvailable = info?.isFile() === true && info.size === settings.modelBytes;

		if (modelAvailable && verify)
			modelAvailable = await verifyFile(settings.modelPath, settings.modelSha256, settings.modelBytes);
	}

	return { ready: runtimeAvailable && modelAvailable, runtimeAvailable, modelAvailable, runtimePath, settings };
}

export async function setupPrivacy(
	precision: PrivacyPrecision,
	localModel?: string,
	localRuntime?: string,
	timeoutMs = 120_000,
) {
	const release = acquireProcessLease(
		join(privacyDirectory(), "setup.lock"),
		new CliError("Another privacy setup is running.", "privacy_setup_in_progress"),
	);

	try {
		return await prepareAssets(precision, localModel, localRuntime, timeoutMs);
	} finally {
		release();
	}
}

async function prepareAssets(
	precision: PrivacyPrecision,
	localModel: string | undefined,
	localRuntime: string | undefined,
	timeoutMs: number,
) {
	let runtimePath = await findPrivacyRuntime(localRuntime);

	if (!(await runtimeReady(runtimePath))) {
		if (localRuntime)
			throw new CliError(
				"The supplied privacy runtime is incompatible or cannot run.",
				"privacy_runtime_unavailable",
			);
		runtimePath = await installRuntime();
	}

	const model = PRIVACY_MODELS[precision];
	const modelPath = localModel ? resolve(localModel) : join(privacyDirectory(), "models", `${model.sha256}.gguf`);

	if (!(await verifyFile(modelPath, model.sha256, model.bytes))) {
		if (localModel)
			throw new CliError(
				"The supplied model does not match the selected precision's pinned checksum.",
				"privacy_checksum_mismatch",
			);
		process.stderr.write(
			`Downloading privacy model (${precision}, ${(model.bytes / 1e9).toFixed(2)} GB). This is a one-time download.\n`,
		);
		let reported = 0;
		await downloadVerified(model.url, modelPath, model.sha256, model.bytes, (received) => {
			const percent = Math.floor((received / model.bytes) * 10) * 10;

			if (percent <= reported) return;
			reported = percent;
			process.stderr.write(`Privacy model: ${percent}% downloaded.\n`);
		});
	}

	const settings: PrivacySettings = {
		version: 1,
		precision,
		modelPath,
		modelSha256: model.sha256,
		modelBytes: model.bytes,
	};

	const worker = new PrivacyWorker(runtimePath, modelPath, 0.5, 1, timeoutMs);

	try {
		await worker.ready();
		await worker.classify("Privacy setup check.");
	} finally {
		await worker.close();
	}

	if (localRuntime) settings.runtimePath = runtimePath;
	const temporary = `${settingsPath()}.${crypto.randomUUID()}.tmp`;

	try {
		await writeFile(temporary, `${JSON.stringify(settings)}\n`, { mode: 0o600 });
		await rename(temporary, settingsPath());
	} finally {
		await rm(temporary, { force: true });
	}

	return { runtimePath, ...settings };
}
