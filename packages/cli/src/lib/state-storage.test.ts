import { afterEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAgentStorage } from "./agent-storage";
import { FileHumanCredentialStorage } from "./human-auth-storage";
import { CliError } from "./json-output";
import { acquireProcessLease } from "./process-lease";
import { emptyState } from "./state-schema";
import { FileStateStorage } from "./state-storage";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "yello-shared-store-"));
	roots.push(directory);
	const file = join(directory, "state.json");

	return { directory, file, store: new FileStateStorage(file) };
}

test("read-only inspection never creates or repairs the state file", () => {
	const f = fixture();
	const reader = new FileStateStorage(f.file, { readOnly: true });
	expect(reader.read()).toEqual(emptyState());
	expect(existsSync(f.file)).toBe(false);
	expect(() => reader.update((state) => state)).toThrow("cannot modify");
	f.store.update((state) => state);
	chmodSync(f.file, 0o640);
	const original = readFileSync(f.file, "utf8");
	mkdirSync(`${f.file}.lock`);
	expect(reader.read().version).toBe(1);
	expect(readFileSync(f.file, "utf8")).toBe(original);
	expect(statSync(f.file).mode & 0o777).toBe(0o640);
});

test("ordinary reads leave private state metadata unchanged", async () => {
	const f = fixture();
	f.store.update((state) => state);
	const before = statSync(f.file, { bigint: true });
	await Bun.sleep(20);

	for (let i = 0; i < 3; i++) expect(new FileStateStorage(f.file).read().version).toBe(1);
	const after = statSync(f.file, { bigint: true });
	expect(after.ctimeNs).toBe(before.ctimeNs);
	expect(after.mtimeNs).toBe(before.mtimeNs);
});

test("ordinary reads repair permissions once and then leave metadata unchanged", async () => {
	const f = fixture();
	f.store.update((state) => state);
	chmodSync(f.file, 0o640);
	const original = readFileSync(f.file, "utf8");
	expect(f.store.read().version).toBe(1);
	expect(statSync(f.file).mode & 0o7777).toBe(0o600);
	expect(readFileSync(f.file, "utf8")).toBe(original);
	const repaired = statSync(f.file, { bigint: true });
	await Bun.sleep(20);
	f.store.read();
	expect(statSync(f.file, { bigint: true }).ctimeNs).toBe(repaired.ctimeNs);
});

for (const contents of ["{", "{}", JSON.stringify({ version: 2 }), JSON.stringify({ ...emptyState(), agent: {} })]) {
	test(`malformed state is rejected before reads or updates (${contents.slice(0, 30)})`, () => {
		const f = fixture();
		writeFileSync(f.file, contents);
		expect(() => f.store.read()).toThrow(expect.objectContaining({ code: "invalid_credential_store" }));
		expect(() => new FileHumanCredentialStorage(f.file).delete("https://example.test")).toThrow("store is invalid");
		expect(readFileSync(f.file, "utf8")).toBe(contents);
		expect(existsSync(`${f.file}.lock`)).toBe(false);
	});
}

test("a credential symlink cannot read or overwrite another store", () => {
	const f = fixture();
	const target = join(f.directory, "target.json");
	writeFileSync(target, JSON.stringify(emptyState()));
	symlinkSync(target, f.file);
	expect(() => f.store.read()).toThrow("store is invalid");
	expect(() => f.store.update((state) => state)).toThrow("store is invalid");
	expect(readFileSync(target, "utf8")).toBe(JSON.stringify(emptyState()));
});

test("failed serialization keeps the prior state and releases the transaction", async () => {
	const f = fixture();
	const human = new FileHumanCredentialStorage(f.file);
	human.set("https://example.test", { accessToken: "fixture", tokenType: "Bearer", expiresAt: "later" });
	const original = readFileSync(f.file, "utf8");
	const agent = new FileAgentStorage(f.file);
	await expect(
		agent.setProviderConfig("https://example.test", {
			version: "1",
			provider_name: "Yello",
			description: "Fixture",
			issuer: "https://example.test",
			algorithms: [],
			modes: [],
			approval_methods: [],
			endpoints: {},
			capabilities: [{ name: "bad-metadata", description: "Cannot be serialized", input: { value: 1n } }],
		}),
	).rejects.toThrow();
	expect(readFileSync(f.file, "utf8")).toBe(original);
	expect(readdirSync(f.directory)).toEqual(["state.json"]);
	agent.setSession("codex:one", "runtime", "https://example.test");
	expect(human.get("https://example.test")?.accessToken).toBe("fixture");
	expect(statSync(f.file).mode & 0o777).toBe(0o600);
	expect(statSync(f.directory).mode & 0o777).toBe(0o700);
});

test("busy admission leaves state unchanged and the write can retry after release", () => {
	const f = fixture();
	const human = new FileHumanCredentialStorage(f.file);
	const credential = { accessToken: "fixture", tokenType: "Bearer", expiresAt: "later" } as const;
	const existing = human.set("https://existing.example.test", credential);
	const original = readFileSync(f.file, "utf8");
	const release = acquireProcessLease(`${f.file}.lock`, new CliError("Fixture lock is held", "fixture_busy"));

	try {
		expect(() => human.set("https://next.example.test", credential)).toThrow(
			expect.objectContaining({ code: "credential_store_busy" }),
		);
		expect(readFileSync(f.file, "utf8")).toBe(original);
	} finally {
		release();
	}

	const next = human.set("https://next.example.test", credential);
	expect(human.get("https://existing.example.test")).toEqual(existing);
	expect(human.get("https://next.example.test")).toEqual(next);
	expect(readdirSync(f.directory)).toEqual(["state.json"]);
});

test("concurrent human and agent writers preserve every other process's records", async () => {
	const f = fixture();

	const source = `
import { FileAgentStorage } from ${JSON.stringify(join(import.meta.dir, "agent-storage.ts"))};
import { FileHumanCredentialStorage } from ${JSON.stringify(join(import.meta.dir, "human-auth-storage.ts"))};
await Bun.stdin.text();
const [file, writer] = process.argv.slice(1);
const human = new FileHumanCredentialStorage(file);
const agent = new FileAgentStorage(file);
const deadline = Date.now() + 15000;
async function write(operation) {
 for (;;) {
  try { return operation(); }
  catch (error) {
   // Lock admission can reject before a write; retry only that documented result.
   if (error?.code !== "credential_store_busy" || Date.now() >= deadline) throw error;
   await Bun.sleep(10);
  }
 }
}
for (let n = 0; n < 20; n++) {
 const key = writer + ":" + n;
 await write(() => human.set("https://" + key + ".example.test", { accessToken: key, tokenType: "Bearer", expiresAt: "later" }));
 await write(() => agent.setSession("codex:" + key, key, "https://example.test"));
}`;

	const children = Array.from({ length: 6 }, (_, index) =>
		Bun.spawn([process.execPath, "--eval", source, f.file, String(index)], {
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
		}),
	);

	for (const child of children) child.stdin.end();

	const results = await Promise.all(
		children.map(async (child) => {
			const errors = await new Response(child.stderr).text();

			return { code: await child.exited, errors };
		}),
	);

	for (const { code, errors } of results) expect(code, errors).toBe(0);
	const state = f.store.read();
	expect(Object.keys(state.humanCredentials)).toHaveLength(120);
	expect(Object.keys(state.agent.sessions)).toHaveLength(120);

	for (let writer = 0; writer < 6; writer++) {
		for (let n = 0; n < 20; n++) {
			const key = `${writer}:${n}`;
			expect(state.humanCredentials[`https://${key}.example.test`]?.accessToken).toBe(key);
			expect(new FileAgentStorage(f.file).getSession(`codex:${key}`, "https://example.test")?.agentId).toBe(key);
		}
	}

	expect(readdirSync(f.directory)).toEqual(["state.json"]);
}, 20_000);

test("an invalid update cannot poison the store for the other identity", () => {
	const f = fixture();
	const human = new FileHumanCredentialStorage(f.file);
	human.set("https://example.test", { accessToken: "fixture", tokenType: "Bearer", expiresAt: "later" });
	const original = readFileSync(f.file, "utf8");
	expect(() => f.store.update((state) => Object.assign(state, { agent: {} }))).toThrow(
		expect.objectContaining({ code: "invalid_credential_store" }),
	);
	expect(readFileSync(f.file, "utf8")).toBe(original);
	expect(human.get("https://example.test")?.accessToken).toBe("fixture");
	expect(existsSync(`${f.file}.lock`)).toBe(false);
});
