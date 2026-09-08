import { expect, test } from "bun:test";
import { deadline, fixture, selected } from "./fixtures/journal";

test("endpoint lock PID reuse is reclaimed and acquisition returns current receiver facts", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	raw.query("INSERT INTO endpoint_lock VALUES (?,?,?,?,?,?,?)").run(
		r.endpoint_key,
		r.id,
		"worker",
		"previous",
		process.pid,
		"reused-start",
		1,
	);
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "worker", 2, deadline());
	expect(lock.owner).not.toBe("previous");
	expect(lock.receiver).toEqual(j.receiver(r.id, deadline()));
	expect(lock.assignment?.receiver_id).toBe(r.id);
});

test("unknown process identity is treated as a live endpoint holder", () => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	raw.query("INSERT INTO endpoint_lock VALUES (?,?,?,?,?,?,?)").run(
		r.endpoint_key,
		r.id,
		"worker",
		"unknown",
		0,
		"unverifiable",
		1,
	);
	expect(() => j.acquireEndpoint(r.id, r.assignment_revision, "worker", 2, deadline())).toThrow(
		expect.objectContaining({ code: "receiver_locked" }),
	);
	expect(j.statusInputs(deadline())[0]?.lock?.alive).toBe("unknown");
});

test("endpointLock reads the exact owner row and observes owner-token release", () => {
	const { journal: j } = fixture();
	const r = selected(j);
	expect(j.endpointLock(r.endpoint_key, deadline())).toBeNull();
	const lock = j.acquireEndpoint(r.id, r.assignment_revision, "maintenance", 1, deadline());
	expect(j.endpointLock(r.endpoint_key, deadline())).toMatchObject({
		owner: lock.owner,
		receiver_id: r.id,
		role: "maintenance",
	});
	expect(j.releaseEndpoint(r.endpoint_key, "wrong", deadline())).toBe(false);
	expect(j.endpointLock(r.endpoint_key, deadline())).toMatchObject({
		owner: lock.owner,
		receiver_id: r.id,
		role: "maintenance",
	});
	expect(j.releaseEndpoint(r.endpoint_key, lock.owner, deadline())).toBe(true);
	expect(j.endpointLock(r.endpoint_key, deadline())).toBeNull();
});
