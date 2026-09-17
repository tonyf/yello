import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CliError } from "./json-output";

function missing(cause: unknown) {
	return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

function dead(pid: number) {
	try {
		process.kill(pid, 0);

		return false;
	} catch (error) {
		return error instanceof Error && "code" in error && error.code === "ESRCH";
	}
}

/** Read the private lease's unique owner token; retained health files do not imply ownership. */
export function readProcessLeaseOwner(path: string): { pid: number; token: string } | undefined {
	try {
		const directory = lstatSync(path);

		if (
			!directory.isDirectory() ||
			(directory.mode & 0o077) !== 0 ||
			(process.getuid && directory.uid !== process.getuid())
		)
			return undefined;
		const entries = readdirSync(path);

		if (entries.length !== 1) return undefined;
		const token = entries[0] ?? "";
		const match = /^owner-(\d+)-[0-9a-f-]+$/.exec(token);

		if (!match) return undefined;
		const owner = lstatSync(join(path, token));

		if (!owner.isFile() || (owner.mode & 0o077) !== 0 || (process.getuid && owner.uid !== process.getuid()))
			return undefined;

		return { pid: Number(match[1]), token };
	} catch (error) {
		if (!missing(error)) throw error;

		return undefined;
	}
}

function reclaim(path: string, legacyStaleMs: number) {
	const stat = lstatSync(path);

	if (stat.isSymbolicLink()) return;

	if (stat.isFile()) {
		// Previous installer releases used empty files. New owners always use directories.
		if (stat.size === 0 && Date.now() - stat.mtimeMs > legacyStaleMs) unlinkSync(path);

		return;
	}

	if (!stat.isDirectory()) return;
	const entries = readdirSync(path);

	if (entries.length === 0) {
		if (Date.now() - stat.mtimeMs > legacyStaleMs) rmdirSync(path);

		return;
	}

	if (entries.length !== 1) return;
	const entry = entries[0] ?? "";
	const owner = /^owner-(\d+)-[0-9a-f-]+$/.exec(entry);

	if (!owner || !dead(Number(owner[1]))) return;
	// Only the contender that removes this exact owner may remove its directory.
	// A competing replacement has a different filename and cannot be released here.
	unlinkSync(join(path, entry));
	rmdirSync(path);
}

/** Local process ownership: dead owners are reclaimable; live owners never expire by age. */
export function acquireProcessLease(path: string, busy: CliError, legacyStaleMs = 30000): () => void {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });

	for (let attempt = 0; attempt < 3; attempt++) {
		try {
			mkdirSync(path, { mode: 0o700 });
		} catch (error) {
			if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;

			try {
				reclaim(path, legacyStaleMs);
			} catch (error) {
				if (!missing(error)) throw busy;
			}

			continue;
		}

		return ownDirectory(path, busy);
	}

	throw busy;
}

function ownDirectory(path: string, busy: CliError): () => void {
	const directory = lstatSync(path);
	const owner = `owner-${process.pid}-${crypto.randomUUID()}`;
	const file = join(path, owner);
	writeFileSync(file, "", { mode: 0o600, flag: "wx" });

	const release = () => {
		try {
			unlinkSync(file);
		} catch {
			return;
		}

		try {
			rmdirSync(path);
		} catch {
			/* Another contender or a replacement owns the directory. */
		}
	};

	const current = lstatSync(path);

	if (current.ino !== directory.ino || current.dev !== directory.dev || readdirSync(path).length !== 1) {
		release();
		throw busy;
	}

	return release;
}
