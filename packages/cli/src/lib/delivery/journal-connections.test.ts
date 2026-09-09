import { expect, test } from "bun:test";
import { MAX_OFFERS, REOFFER_MS } from "./constants";
import { attempt, baseline, channelFixture, deadline, enqueue, fixture, selected, selector } from "./fixtures/journal";

function connected() {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	const c = f.journal.connect(r.id, a, "codex", 10, deadline());
	if (!c) throw new Error("connection");
	return { ...f, r, a, c, fences: { ...a, connectionGeneration: c.generation } };
}

test("probe ack requires exact probe-<gen>, and ack before settle survives", () => {
	const { journal: j, r, c, fences: f } = connected();
	const probe = j.reserveProbe(r.id, f, 11, deadline());
	if (!probe) throw new Error("probe");
	expect(() => j.ack({ ...selector(r, "probe-wrong"), connectionGeneration: c.generation }, 12, deadline())).toThrow(
		expect.objectContaining({ code: "batch_mismatch" }),
	);
	const s = { ...selector(r, `probe-${c.generation}`), connectionGeneration: c.generation };
	expect(j.ack(s, 12, deadline()).advanced).toBe(true);
	expect(j.settleProbe(probe, { kind: "rejected" }, deadline())).toBe(false);
	expect(j.connection(r.id, deadline())).toMatchObject({ verified_at: 12, probe: null });
	expect(j.ack(s, 13, deadline()).advanced).toBe(false);
});

test("stale disconnect does not deactivate a replacement connection", () => {
	const { journal: j, r, a, c } = connected();
	const replacement = j.connect(r.id, a, "codex", 11, deadline());
	if (!replacement) throw new Error("replacement");
	expect(j.deactivate(r.id, c.generation, a.owner, deadline())).toBe(false);
	expect(j.connection(r.id, deadline())).toMatchObject({ generation: replacement.generation, active: 1 });
	expect(j.deactivate(r.id, replacement.generation, "stale", deadline())).toBe(false);
});

test("definitive probe rejection does not consume budget", () => {
	const { journal: j, r, fences: f } = connected();
	const probe = j.reserveProbe(r.id, f, 11, deadline());
	if (!probe) throw new Error("probe");
	j.settleProbe(probe, { kind: "rejected" }, deadline());
	expect(j.connection(r.id, deadline())).toMatchObject({ probe: null, probe_offers: 0, verified_at: null });
});

test("probe exhaustion never blocks message reservations or adds probes to inbox", () => {
	const { journal: j, r, a, fences: f } = connected();
	for (let n = 0; n < MAX_OFFERS; n++) expect(j.reserveProbe(r.id, f, n * REOFFER_MS, deadline())).not.toBeNull();
	expect(j.reserveProbe(r.id, f, MAX_OFFERS * REOFFER_MS, deadline())).toBeNull();
	expect(j.inbox(r.id, deadline())).toEqual([]);
	enqueue(j, r, a);
	expect(j.reserve({ receiverId: r.id, fences: f, via: "codex" }, MAX_OFFERS * REOFFER_MS, deadline())).not.toBeNull();
});
test("Claude shell probe ack needs generation and a reserved probe but no MCP binding tuple", () => {
	const { j, r, captured } = channelFixture();
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "channel", 2, deadline(), captured);
	const f = { ...captured, owner: lock.owner };
	const c = j.connect(r.id, f, "claude", 3, deadline());
	if (!c) throw new Error("Expected connection");
	const s = { ...selector(r, `probe-${c.generation}`), connectionGeneration: c.generation };
	expect(() => j.ack(selector(r, s.batchId), 4, deadline())).toThrow(
		expect.objectContaining({ code: "batch_mismatch" }),
	);
	expect(() => j.ack(s, 4, deadline())).toThrow(expect.objectContaining({ code: "batch_not_offered" }));
	const probe = j.reserveProbe(r.id, { ...f, connectionGeneration: c.generation }, 5, deadline());
	if (!probe) throw new Error("Expected probe");
	expect(j.ack(s, 6, deadline()).advanced).toBe(true);
});
