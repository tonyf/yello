import { chmod, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { cliCommand } from "@/lib/current-cli";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";

export async function fileDigest(path: string) {
	const hash = new Bun.CryptoHasher("sha256");

	for await (const chunk of Bun.file(path).stream()) hash.update(chunk);

	return hash.digest("hex");
}

export async function verifyFile(path: string, sha256: string, bytes?: number) {
	try {
		const info = await stat(path);

		return info.isFile() && (bytes === undefined || info.size === bytes) && (await fileDigest(path)) === sha256;
	} catch {
		return false;
	}
}

/** Stream to a private staging file; only verified bytes become visible. */
export async function downloadVerified(
	url: string,
	destination: string,
	sha256: string,
	maxBytes: number,
	progress?: (bytes: number) => void,
	idleTimeoutMs = 60_000,
) {
	await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
	const partial = `${destination}.${crypto.randomUUID()}.partial`;
	const abort = new AbortController();
	let timeout = setTimeout(() => abort.abort(), idleTimeoutMs);
	let previousBytes = 0;
	const caller = requestScope.getStore();
	const signal = caller ? AbortSignal.any([abort.signal, caller]) : abort.signal;

	try {
		await downloadToFile(url, partial, sha256, maxBytes, signal, (bytes) => {
			if (bytes > previousBytes) {
				clearTimeout(timeout);
				timeout = setTimeout(() => abort.abort(), idleTimeoutMs);
				previousBytes = bytes;
			}

			progress?.(bytes);
		});
		await rename(partial, destination);
	} catch (error) {
		if (error instanceof CliError) throw error;
		throw new CliError(
			`Privacy asset download failed. Run ${cliCommand(["privacy", "setup"])} again to retry.`,
			"privacy_download_failed",
		);
	} finally {
		clearTimeout(timeout);
		abort.abort();
		await rm(partial, { force: true });
	}
}

async function downloadToFile(
	url: string,
	path: string,
	sha256: string,
	maxBytes: number,
	signal: AbortSignal,
	progress?: (bytes: number) => void,
) {
	const response = await fetch(url, { signal, redirect: "follow" });

	if (!response.ok || !response.body) throw new CliError("Privacy asset download failed.", "privacy_download_failed");
	const file = await open(path, "wx", 0o600);
	const hash = new Bun.CryptoHasher("sha256");
	let received = 0;

	try {
		for await (const chunk of response.body) {
			received += chunk.byteLength;

			if (received > maxBytes)
				throw new CliError("Privacy asset exceeds its expected size.", "privacy_download_failed");
			hash.update(chunk);
			await file.writeFile(chunk);
			progress?.(received);
		}

		if (hash.digest("hex") !== sha256)
			throw new CliError("Privacy asset checksum verification failed.", "privacy_checksum_mismatch");
		await file.sync();
	} finally {
		await file.close();
	}
}

export async function makeExecutable(path: string) {
	if (process.platform !== "win32") await chmod(path, 0o700);
}
