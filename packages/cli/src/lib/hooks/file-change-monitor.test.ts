import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileHumanCredentialStorage } from "../human-auth-storage";
import { FileStateStorage } from "../state-storage";
import { monitorFileChanges } from "./file-change-monitor";

async function until(predicate: () => boolean) {
	const deadline = Date.now() + 2000;

	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error("File change was not observed");
		await Bun.sleep(5);
	}
}

test("directory watches survive repeated atomic replacements and stop on cleanup", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-file-monitor-"));
	const file = join(directory, "state.json");
	writeFileSync(file, "initial");
	let observed = "initial";
	let calls = 0;

	const stop = monitorFileChanges([file], () => {
		calls++;
		observed = readFileSync(file, "utf8");
	});

	try {
		for (const value of ["one", "two", "three"]) {
			writeFileSync(join(directory, "temporary"), value);
			renameSync(join(directory, "temporary"), file);
			await until(() => observed === value);
		}

		await Bun.sleep(30);
		const settled = calls;
		await Bun.sleep(100);
		expect(calls).toBe(settled);
		stop();
		writeFileSync(file, "after close");
		await Bun.sleep(30);
		expect(calls).toBe(settled);
	} finally {
		stop();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("state readers settle after a notification and still observe later writes", async () => {
	const directory = mkdtempSync(join(tmpdir(), "yello-state-monitor-"));
	const file = join(directory, "state.json");
	const writer = new FileHumanCredentialStorage(file);
	const server = "https://example.test";
	const write = (accessToken: string) => writer.set(server, { accessToken, tokenType: "Bearer", expiresAt: "later" });
	write("initial");

	const readers = Array.from({ length: 2 }, () => ({
		store: new FileStateStorage(file),
		observed: "initial",
		calls: 0,
	}));

	const stops = readers.map((reader) =>
		monitorFileChanges([file], () => {
			reader.calls++;
			reader.observed = reader.store.read().humanCredentials[server]!.accessToken;
		}),
	);

	try {
		for (const value of ["one", "two"]) {
			write(value);
			await until(() => readers.every((reader) => reader.observed === value));
			// Allow duplicate native events from the atomic replacement to drain.
			await Bun.sleep(200);
			const settled = readers.map((reader) => reader.calls);
			await Bun.sleep(200);
			expect(readers.map((reader) => reader.calls)).toEqual(settled);
		}
	} finally {
		for (const stop of stops) stop();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("slow repair attaches a missing directory and recovers a replaced directory", async () => {
	const root = mkdtempSync(join(tmpdir(), "yello-monitor-repair-"));
	const directory = join(root, "state");
	const file = join(directory, "state.json");
	let observed = "";

	const stop = monitorFileChanges(
		[file],
		() => {
			observed = readFileSync(file, "utf8");
		},
		40,
	);

	try {
		mkdirSync(directory);
		writeFileSync(file, "created after watch");
		await until(() => observed === "created after watch");
		renameSync(directory, join(root, "old"));
		mkdirSync(directory);
		writeFileSync(file, "replacement directory");
		await until(() => observed === "replacement directory");
		writeFileSync(join(directory, "temporary"), "replacement file");
		renameSync(join(directory, "temporary"), file);
		await until(() => observed === "replacement file");
		expect(observed).toBe("replacement file");
	} finally {
		stop();
		rmSync(root, { recursive: true, force: true });
	}
});
