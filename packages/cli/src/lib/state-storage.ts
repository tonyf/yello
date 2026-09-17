import {
	chmodSync,
	closeSync,
	existsSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { CliError } from "./json-output";
import { stateFile } from "./paths";
import { acquireProcessLease } from "./process-lease";
import { emptyState, YelloState } from "./state-schema";

function privateMode(path: string, mode: number) {
	try {
		chmodSync(path, mode);
	} catch {
		// Some supported filesystems do not implement POSIX modes.
	}
}

function acquireStateLock(file: string) {
	const deadline = Date.now() + 2_000;
	const busy = new CliError("Yello state store is busy; retry the command.", "credential_store_busy");

	for (;;) {
		try {
			return acquireProcessLease(`${file}.lock`, busy);
		} catch (error) {
			if (error !== busy || Date.now() >= deadline) throw error;
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
		}
	}
}

function writeState(file: string, state: YelloState) {
	const contents = `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`;

	if (!YelloState.safeParse(JSON.parse(contents)).success)
		throw new CliError("Yello state update has an unsupported or malformed format.", "invalid_credential_store");
	const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
	let descriptor: number | undefined;

	try {
		descriptor = openSync(temporary, "wx", 0o600);
		writeFileSync(descriptor, contents);
		fsyncSync(descriptor);
		closeSync(descriptor);
		descriptor = undefined;
		renameSync(temporary, file);
	} finally {
		if (descriptor !== undefined) closeSync(descriptor);

		if (existsSync(temporary)) unlinkSync(temporary);
	}
}

/** Human and agent adapters share this file and the same read-modify-write transaction. */
export class FileStateStorage {
	constructor(
		readonly file = stateFile(),
		private readonly options: { readOnly?: boolean } = {},
	) {}

	read(): YelloState {
		try {
			let stat;

			try {
				stat = lstatSync(this.file);
			} catch (error) {
				if (error instanceof Error && "code" in error && error.code === "ENOENT") return emptyState();
				throw error;
			}

			if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("state path is not a regular file");

			if (process.getuid !== undefined && stat.uid !== process.getuid())
				throw new Error("state file is owned by another user");

			// Even an unchanged chmod wakes state watchers, whose reads would trigger another event.
			if (!this.options.readOnly && (stat.mode & 0o7777) !== 0o600) privateMode(this.file, 0o600);
			const parsed = YelloState.safeParse(JSON.parse(readFileSync(this.file, "utf8")));

			if (!parsed.success) throw new Error("unsupported or malformed state format");

			return parsed.data;
		} catch (error) {
			throw new CliError(`Yello state store is invalid: ${this.file}`, "invalid_credential_store", undefined, {
				cause: error instanceof Error ? error.message : String(error),
			});
		}
	}

	update(change: (state: YelloState) => YelloState): void {
		if (this.options.readOnly)
			throw new CliError("Credential inspection cannot modify the store.", "read_only_storage");
		const directory = dirname(this.file);
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		privateMode(directory, 0o700);
		const release = acquireStateLock(this.file);

		try {
			writeState(this.file, change(this.read()));
		} finally {
			release();
		}
	}
}
