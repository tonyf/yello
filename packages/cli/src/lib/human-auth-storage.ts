import { stateFile } from "./paths";
import type { HumanCredential } from "./state-schema";
import { FileStateStorage } from "./state-storage";

export type { HumanCredential } from "./state-schema";

export class FileHumanCredentialStorage {
	readonly file: string;
	private readonly store: FileStateStorage;

	constructor(file = stateFile()) {
		this.store = new FileStateStorage(file);
		this.file = this.store.file;
	}

	get(serverUrl: string): HumanCredential | null {
		return this.store.read().humanCredentials[serverUrl] ?? null;
	}

	set(serverUrl: string, credential: Omit<HumanCredential, "updatedAt">): HumanCredential {
		const saved = { ...credential, updatedAt: new Date().toISOString() };
		this.store.update((state) => ({
			...state,
			humanCredentials: { ...state.humanCredentials, [serverUrl]: saved },
		}));

		return saved;
	}

	delete(serverUrl: string): void {
		this.store.update((state) => {
			const humanCredentials = { ...state.humanCredentials };
			delete humanCredentials[serverUrl];

			return { ...state, humanCredentials };
		});
	}
}
