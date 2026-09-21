import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNotificationBackend } from "./backend";
import { NotificationService } from "./service";

const directories: string[] = [];

type Backend = ReturnType<typeof createNotificationBackend>;

type Status = Awaited<ReturnType<Backend["probe"]>>;

type Result = Awaited<ReturnType<Backend["send"]>>;

afterEach(async () => {
	for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function fixture() {
	const root = await mkdtemp(join(tmpdir(), "yello-notifications-"));
	directories.push(root);

	const locations = {
		directory: join(root, "state"),
		destination: join(root, "helper"),
		bundledDirectory: undefined,
		platform: "linux" as const,
	};

	let status: Status = { available: true, authorization: "unknown" };
	let result: Result = { status: "submitted" };
	let count = 0;
	let active = 0;
	let maximum = 0;

	const backend: Backend = {
		kind: "linux",
		probe: async () => status,
		setup: async () => status,
		send: async () => {
			count++;
			active++;
			maximum = Math.max(maximum, active);
			await Bun.sleep(30);
			active--;

			return result;
		},
	};

	return {
		root,
		locations,
		backend,
		service: new NotificationService(locations, backend),
		setStatus: (next: Status) => {
			status = next;
		},
		setResult: (next: Result) => {
			result = next;
		},
		counts: () => ({ count, maximum }),
	};
}

const notice = { title: "Task finished", message: "Ready for review" };

test("status is read-only and send requires explicit setup", async () => {
	const f = await fixture();
	expect(await f.service.status()).toMatchObject({ enabled: false, ready: false });
	expect(existsSync(f.locations.directory)).toBe(false);
	await expect(f.service.send(notice)).rejects.toMatchObject({ code: "notifications_disabled" });
	expect(f.counts().count).toBe(0);
});

test("independent callers serialize against the same user lease and honor disable", async () => {
	const f = await fixture();
	await f.service.setup();
	const peer = new NotificationService(f.locations, f.backend);

	const sent = await Promise.all([
		f.service.send({ ...notice, id: "event:1" }),
		peer.send({ ...notice, id: "event:2" }),
	]);

	expect(sent.map((result) => result.id)).toEqual(["event:1", "event:2"]);
	expect(f.counts()).toEqual({ count: 2, maximum: 1 });
	await peer.disable();
	await expect(f.service.send(notice)).rejects.toMatchObject({ code: "notifications_disabled" });
	expect(f.counts().count).toBe(2);
});

test("permission revocation prevents submission and failed setup does not enable", async () => {
	const f = await fixture();
	f.setStatus({ available: true, authorization: "denied", reason: "permission-denied" });
	await expect(f.service.setup()).rejects.toMatchObject({ code: "notifications_not_ready" });
	expect(existsSync(join(f.locations.directory, "settings.json"))).toBe(false);
	f.setStatus({ available: true, authorization: "authorized" });
	await f.service.setup();
	f.setStatus({ available: true, authorization: "denied" });
	await expect(f.service.send(notice)).rejects.toMatchObject({ code: "notifications_not_ready" });
	expect(await f.service.status()).toMatchObject({ enabled: true, ready: false });
	expect(f.counts().count).toBe(0);
});

test("uncertain submissions are reported once and never retried or recorded as successful", async () => {
	const f = await fixture();
	await f.service.setup();
	f.setResult({ status: "uncertain", reason: "timeout" });
	await expect(f.service.send(notice)).rejects.toMatchObject({ code: "notification_outcome_unknown" });
	expect(f.counts().count).toBe(1);
	f.setResult({ status: "submitted" });
	expect(await f.service.send(notice)).toMatchObject({ status: "submitted" });
	expect(f.counts().count).toBe(2);
	expect(await readFile(join(f.locations.directory, "settings.json"), "utf8")).not.toContain(notice.message);
});

test("invalid content fails before invoking the backend; settings corruption fails closed", async () => {
	const f = await fixture();

	for (const input of [
		{ ...notice, message: "\0secret" },
		{ ...notice, title: " " },
		{ ...notice, message: "x".repeat(4001) },
		{ ...notice, id: "../bad" },
	])
		await expect(f.service.send(input)).rejects.toMatchObject({ code: "invalid_arguments" });
	expect(existsSync(f.locations.directory)).toBe(false);
	await mkdir(f.locations.directory);
	await writeFile(join(f.locations.directory, "settings.json"), "broken");
	await expect(f.service.send(notice)).rejects.toMatchObject({ code: "notifications_invalid_settings" });
	expect(f.counts().count).toBe(0);
	await f.service.disable();
	expect(await f.service.status()).toMatchObject({ enabled: false });
});

test("setup installs a stable macOS application without replacing an unrelated app", async () => {
	const f = await fixture();
	const bundle = join(f.root, "bundle");
	const contents = join(bundle, "Yello.app/Contents");
	await mkdir(contents, { recursive: true });
	await writeFile(
		join(contents, "Info.plist"),
		"<key>CFBundleIdentifier</key><string>sh.yello.notifications</string>",
	);

	const locations = {
		...f.locations,
		platform: "darwin" as const,
		bundledDirectory: bundle,
		destination: join(f.root, "Applications/Yello Notifications.app"),
	};

	const service = new NotificationService(locations, f.backend);
	await service.setup();
	expect(await readFile(join(locations.destination, "Contents/Info.plist"), "utf8")).toContain(
		"sh.yello.notifications",
	);
	await service.setup();
	await writeFile(join(locations.destination, "Contents/Info.plist"), "unrelated application");
	await expect(service.setup()).rejects.toMatchObject({ code: "notifications_destination_conflict" });
	expect(await readFile(join(locations.destination, "Contents/Info.plist"), "utf8")).toBe("unrelated application");
});
