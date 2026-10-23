import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAgentStorage } from "@/lib/agent-storage";
import { emptyState } from "../state-schema";
import { initialPreference, matchesPeer, normalizeSelection, preferenceKey } from "./subscription";

const directories: string[] = [];

afterEach(() => {
	for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
	const directory = mkdtempSync(join(tmpdir(), "yello-subscriptions-"));
	directories.push(directory);
	const file = join(directory, "state.json");
	const target = { contextKey: "codex:first", serverUrl: "https://example.test", profileId: crypto.randomUUID() };
	const revision = crypto.randomUUID();
	const saved = emptyState();
	saved.agent.assignments[target.contextKey] = {
		contextKey: target.contextKey,
		serverUrl: target.serverUrl,
		identityId: target.profileId,
		runtimeId: crypto.randomUUID(),
		handle: "alice/reviewer",
		revision,
	};
	saved.agent.startups.untouched = {
		version: 1,
		contextKey: "untouched",
		serverUrl: target.serverUrl,
		attemptId: "fixture",
		phase: "reserved",
		expectedRevision: null,
		failure: { code: "fixture" },
	};
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });

	return { storage: new FileAgentStorage(file), target, revision, file };
}

test("ephemeral defaults to all; persistent remains unconfigured; keys isolate thread, server, and profile", () => {
	const { target } = fixture();
	expect(initialPreference(target, "ephemeral").selection).toEqual({ mode: "all" });
	expect(initialPreference(target, "persistent").selection).toEqual({ mode: "unconfigured" });

	for (const key of ["contextKey", "serverUrl", "profileId"] as const)
		expect(preferenceKey({ ...target, [key]: "different" })).not.toBe(preferenceKey(target));
});

test("selection persists on resume; paused peer filters are normalized and survive repeated startup", () => {
	const f = fixture();
	const first = f.storage.initializeDeliveryPreference(f.target, "persistent", f.revision);
	const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];

	const changed = f.storage.updateDeliveryPreference(f.target, f.revision, first.revision, {
		selection: { mode: "peers", peerProfileIds: [b, a, b] },
		paused: true,
		questionOffered: true,
	});

	expect(changed.selection).toEqual({ mode: "peers", peerProfileIds: [a, b].sort() });
	expect(new FileAgentStorage(f.file).initializeDeliveryPreference(f.target, "persistent", f.revision)).toEqual(
		changed,
	);
	expect(f.storage.updateDeliveryPreference(f.target, f.revision, changed.revision, changed)).toEqual(changed);
	const saved = JSON.parse(readFileSync(f.file, "utf8"));
	expect(saved.agent.startups.untouched.failure).toEqual({ code: "fixture" });
	expect(Object.keys(saved.agent.deliveryPreferences[preferenceKey(f.target)]).sort()).toEqual([
		"contextKey",
		"paused",
		"profileId",
		"questionOffered",
		"revision",
		"selection",
		"serverUrl",
		"version",
	]);
});

test("stale questions, assignments, and corrupt versions cannot overwrite a saved choice", () => {
	const f = fixture();
	const first = f.storage.initializeDeliveryPreference(f.target, "persistent", f.revision);
	const change = { selection: { mode: "all" as const }, paused: false, questionOffered: true };
	const current = f.storage.updateDeliveryPreference(f.target, f.revision, first.revision, change);
	expect(() => f.storage.updateDeliveryPreference(f.target, f.revision, first.revision, change)).toThrow(
		"selection changed",
	);
	expect(() => f.storage.updateDeliveryPreference(f.target, "stale", current.revision, change)).toThrow(
		"assignment changed",
	);
	expect(f.storage.getDeliveryPreference(f.target)).toEqual(current);
	const saved = JSON.parse(readFileSync(f.file, "utf8"));
	saved.agent.deliveryPreferences[preferenceKey(f.target)].version = 99;
	writeFileSync(f.file, JSON.stringify(saved));
	expect(() => f.storage.initializeDeliveryPreference(f.target, "ephemeral", f.revision)).toThrow(
		"state store is invalid",
	);
});

test("peer matching uses exact profile IDs; no empty peer set or implicit owner/handle match", () => {
	const selected = crypto.randomUUID();
	const selection = normalizeSelection({ mode: "peers", peerProfileIds: [selected] });
	expect(matchesPeer(selection, selected)).toBe(true);
	expect(matchesPeer(selection, crypto.randomUUID())).toBe(false);
	expect(matchesPeer(selection, "alice/reviewer")).toBe(false);
	expect(() => normalizeSelection({ mode: "peers", peerProfileIds: [] })).toThrow();
});
