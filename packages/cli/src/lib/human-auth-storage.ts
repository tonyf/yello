import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

export type HumanCredential = {
	accessToken: string;
	tokenType: "Bearer";
	expiresAt: string;
	updatedAt: string;
};

type HumanCredentialState = {
	version: 1;
	credentials: Record<string, HumanCredential>;
	updatedAt: string;
};

function emptyState(): HumanCredentialState {
	return { version: 1, credentials: {}, updatedAt: new Date(0).toISOString() };
}

function humanCredentialFile(): string {
	const override = process.env.YELLO_CONFIG_DIR?.trim();

	return override ? join(override, "credentials.json") : join(homedir(), ".yello", "credentials.json");
}

function ensurePrivateDirectory(directory: string): void {
	mkdirSync(directory, { recursive: true, mode: 0o700 });

	try {
		chmodSync(directory, 0o700);
	} catch {
		// Some filesystems do not implement POSIX modes.
	}
}

function writeState(file: string, state: HumanCredentialState): void {
	ensurePrivateDirectory(dirname(file));
	state.updatedAt = new Date().toISOString();
	const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	renameSync(temporary, file);

	try {
		chmodSync(file, 0o600);
	} catch {
		// Some filesystems do not implement POSIX modes.
	}
}

export class FileHumanCredentialStorage {
	readonly file: string;

	constructor(file = humanCredentialFile()) {
		this.file = file;
	}

	get(serverUrl: string): HumanCredential | null {
		return this.read().credentials[serverUrl] ?? null;
	}

	set(serverUrl: string, credential: Omit<HumanCredential, "updatedAt">): HumanCredential {
		const saved = { ...credential, updatedAt: new Date().toISOString() };
		const state = this.read();
		writeState(this.file, {
			...state,
			credentials: { ...state.credentials, [serverUrl]: saved },
		});

		return saved;
	}

	delete(serverUrl: string): void {
		const state = this.read();

		if (!(serverUrl in state.credentials)) return;
		const credentials = { ...state.credentials };
		delete credentials[serverUrl];
		writeState(this.file, { ...state, credentials });
	}

	private read(): HumanCredentialState {
		if (!existsSync(this.file)) return emptyState();
		const file = lstatSync(this.file);

		if (file.isSymbolicLink() || !file.isFile()) throw new Error("credential path is not a regular file");

		if (process.getuid !== undefined && file.uid !== process.getuid()) {
			throw new Error("credential file is owned by another user");
		}

		try {
			chmodSync(this.file, 0o600);
		} catch {
			// Some filesystems do not implement POSIX modes.
		}

		const parsed = z
			.object({
				version: z.literal(1),
				credentials: z.record(
					z.string(),
					z.object({
						accessToken: z.string(),
						tokenType: z.literal("Bearer"),
						expiresAt: z.string(),
						updatedAt: z.string(),
					}),
				),
				updatedAt: z.string().catch(new Date(0).toISOString()),
			})
			.safeParse(JSON.parse(readFileSync(this.file, "utf8")));

		if (!parsed.success) throw new Error("unsupported human credential format");

		return parsed.data;
	}
}
