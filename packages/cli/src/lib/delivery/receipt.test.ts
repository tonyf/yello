import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { codexContext } from "@/lib/session-context";
import { SessionStore } from "@/lib/session-store";
import { validateAction } from "./actions";
import { ReceiverEngine } from "./engine";
import { processIdentity } from "./process-identity";
import { ReceiverStore } from "./store";
import type { DeliveryClient, NativeAdapter, NativeEvent } from "./types";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0).reverse()) close();
});
function fixture() {
	const root = mkdtempSync("/tmp/yello-receipt-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "state.sqlite");
	const store = new ReceiverStore(path);
	cleanup.push(() => store.close());
	const sessions = new SessionStore(store);
	const context = codexContext("task-one");
	const selection = {
		context,
		serverUrl: "https://example.test",
		identityId: "identity-one",
		runtimeId: "runtime-one",
		handle: "owner/one",
		endpoint: { harness: "codex" as const, threadId: "task-one", socketPath: "/tmp/socket" },
	};
	const assignment = sessions.select(selection);
	const id = assignment.receiverId;
	if (!id) throw new Error("Expected a receiver");
	const lock = store.acquire(id);
	cleanup.push(lock.release);
	let generation = "connection-one";
	const events: NativeEvent[] = [];
	const adapter: NativeAdapter = {
		get connectionGeneration() {
			return generation;
		},
		ready: async () => true,
		submit: async (event) => {
			events.push(event);
			return { harness: "codex", turnId: "turn" };
		},
		reconcile: async () => ({ status: "accepted", receipt: { harness: "codex", turnId: "turn" } }),
		close: async () => {},
	};
	const client: DeliveryClient = {
		check: async () => {},
		subscribe: async function* () {
			yield { type: "initialized" };
		},
		close: () => {},
	};
	return {
		store,
		sessions,
		context,
		selection,
		assignment,
		id,
		path,
		lock,
		events,
		adapter,
		client,
		reconnect: () => {
			generation = "connection-two";
		},
		engine: new ReceiverEngine(store, id, lock.owner, client, adapter),
	};
}

test("empty discovery and a live connection stay unverified until explicit model receipt", async () => {
	const f = fixture();
	await f.engine.tick();
	expect(f.events).toHaveLength(1);
	expect(f.events[0].kind).toBe("probe");
	expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
	await f.engine.tick();
	expect(f.store.pending(f.id)?.id).toBe(f.events[0].id);
	f.store.acknowledge(f.id, f.events[0].id);
	expect(f.store.connection(f.id)?.verifiedAt).toBeNumber();
	expect(f.store.db.query("SELECT * FROM source").all()).toEqual([]);
	const reopened = new ReceiverStore(f.path);
	try {
		expect(reopened.acknowledge(f.id, f.events[0].id)).toBe(false);
	} finally {
		reopened.close();
	}
});

test("reconnect invalidates readiness and rejects old-generation receipt selectors", async () => {
	const f = fixture();
	await f.engine.tick();
	f.store.acknowledge(f.id, f.events[0].id);
	f.reconnect();
	await f.engine.tick();
	expect(f.events).toHaveLength(2);
	expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
	expect(() =>
		validateAction(
			f.store,
			f.id,
			{ receiverId: f.id, revision: f.assignment.revision, connectionGeneration: "connection-one" },
			f.context,
		),
	).toThrow("old native connection");
	expect(f.store.pending(f.id)?.id).toBe(f.events[1].id);
});

test("a receipt racing the submission response cannot restore pending state", async () => {
	const f = fixture();
	f.adapter.submit = async (event) => {
		f.store.acknowledge(f.id, event.id);
		return { harness: "codex", turnId: "turn" };
	};
	await f.engine.tick();
	expect(f.store.pending(f.id)).toBeNull();
	expect(f.store.connection(f.id)?.verifiedAt).toBeNumber();
	expect(f.store.get(f.id).status.state).not.toBe("awaiting_acknowledgement");
});

test("authorization failure cannot produce a readiness probe", async () => {
	const f = fixture();
	f.client.check = async () => {
		throw new Error("runtime revoked");
	};
	await f.engine.tick();
	expect(f.events).toEqual([]);
	expect(f.store.connection(f.id)).toBeNull();
	expect(f.store.get(f.id).enabled).toBe(false);
});

test.each([
	"response",
	"error",
])("a receipt during reconciliation clears stale status after a native %s", async (outcome) => {
	const f = fixture();
	await f.engine.tick();
	f.store.status(f.id, { state: "needs_attention", code: "delivery_outcome_unknown" });
	f.adapter.reconcile = async (pending) => {
		f.store.acknowledge(f.id, pending.id);
		if (outcome === "error") throw new Error("Response lost after receipt");
		return { status: "unknown" };
	};
	await f.engine.tick();
	expect(f.store.pending(f.id)).toBeNull();
	expect(f.store.get(f.id).status).toEqual({ state: "listening" });
	expect(f.store.connection(f.id)?.verifiedAt).toBeNumber();
});

test("stale action selectors cannot follow a switched assignment or another context", () => {
	const f = fixture();
	const selector = { receiverId: f.id, revision: f.assignment.revision };
	expect(() => validateAction(f.store, f.id, selector, codexContext("other"))).toThrow("does not belong");
	expect(() => validateAction(f.store, f.id, {}, f.context)).toThrow("does not belong");
	f.lock.release();
	f.sessions.select({ ...f.selection, identityId: "identity-two", runtimeId: "runtime-two", handle: "owner/two" });
	expect(() => validateAction(f.store, f.id, selector, f.context)).toThrow("earlier session assignment");
});

test.each([
	0, 3, 4,
])("migration from schema %i rejects live workers atomically and fences older binaries", (version) => {
	const root = mkdtempSync("/tmp/yello-migration-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "legacy.sqlite");
	const legacy = new Database(path);
	cleanup.push(() => legacy.close());
	legacy.exec(
		"CREATE TABLE worker_lock(endpoint_key TEXT PRIMARY KEY,owner TEXT,pid INTEGER,protocol INTEGER NOT NULL)",
	);
	legacy.exec(`PRAGMA user_version=${version}`);
	legacy.query("INSERT INTO worker_lock VALUES ('endpoint','old',?,3)").run(process.pid);
	if (version === 4) {
		legacy.exec("ALTER TABLE worker_lock ADD COLUMN process_start TEXT");
		legacy.query("UPDATE worker_lock SET process_start=?").run(processIdentity(process.pid));
	}
	expect(() => new ReceiverStore(path)).toThrow("Stop existing delivery workers");
	expect(legacy.query("SELECT name FROM sqlite_master WHERE name='session_assignment'").get()).toBeNull();
	expect(legacy.query("PRAGMA user_version").get()).toEqual({ user_version: version });
	legacy.exec("DELETE FROM worker_lock");
	const migrated = new ReceiverStore(path);
	try {
		expect(() =>
			legacy.exec(
				"INSERT INTO worker_lock(endpoint_key,owner,pid,protocol,process_start) VALUES ('endpoint','old',1,4,'old')",
			),
		).toThrow("NOT NULL");
	} finally {
		migrated.close();
	}
});

test("a transport reconnect preserves the native connection's receipt proof", async () => {
	const f = fixture();
	await f.engine.tick();
	f.store.acknowledge(f.id, f.events[0].id);
	const verified = f.store.connection(f.id);
	await f.engine.tick(); // The fixture stream ends after initialization.
	expect(f.store.connection(f.id)).toEqual(verified);
	expect(f.store.connection(f.id)?.active).toBe(true);
	expect(f.events).toHaveLength(1);
});

test.each([
	"submitting",
	"accepted",
] as const)("offline resolution retires a %s probe without verifying readiness", async (phase) => {
	const f = fixture();
	await f.engine.tick();
	const probe = f.events[0];
	if (phase === "submitting") f.store.transition(f.id, probe.id, "submitting");
	const checkpoints = f.store.checkpoints(f.id);
	f.store.disable(f.id);
	f.lock.release();
	expect(() => f.store.acknowledge(f.id, probe.id)).toThrow("old native connection");
	f.store.resolve(f.id, probe.id, "received");
	expect(f.store.pending(f.id)).toBeNull();
	expect(f.store.checkpoints(f.id)).toEqual(checkpoints);
	expect(f.store.connection(f.id)).toMatchObject({ active: false });
	expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
	expect(f.store.acknowledge(f.id, probe.id)).toBe(false); // Completion survives without native receipt proof.
	const other = f.sessions.select({
		...f.selection,
		identityId: "identity-two",
		runtimeId: "runtime-two",
		preference: "manual",
	});
	expect(other.identityId).toBe("identity-two");
	f.sessions.select({ ...f.selection, preference: "auto" });
	f.store.connected(f.id, "fresh-connection", Date.now());
	f.store.ensureProbe(f.id);
	const fresh = f.store.pending(f.id);
	if (!fresh) throw new Error("Expected fresh readiness probe");
	expect(fresh.id).not.toBe(probe.id);
	expect(f.store.connection(f.id)?.verifiedAt).toBeUndefined();
	f.store.transition(f.id, fresh.id, "submitting");
	f.store.acknowledge(f.id, fresh.id);
	expect(f.store.connection(f.id)?.verifiedAt).toBeNumber();
});

test("migration reclaims a schema-4 lock whose process identity no longer matches", () => {
	const root = mkdtempSync("/tmp/yello-stale-lock-upgrade-");
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	const path = join(root, "legacy.sqlite");
	const legacy = new Database(path);
	cleanup.push(() => legacy.close());
	legacy.exec(
		"CREATE TABLE worker_lock(endpoint_key TEXT PRIMARY KEY,owner TEXT,pid INTEGER,protocol INTEGER,process_start TEXT); PRAGMA user_version=4;",
	);
	legacy.query("INSERT INTO worker_lock VALUES ('endpoint','old',?,4,'different-process')").run(process.pid);
	const store = new ReceiverStore(path);
	try {
		expect(store.db.query("SELECT * FROM worker_lock").all()).toEqual([]);
	} finally {
		store.close();
	}
});
