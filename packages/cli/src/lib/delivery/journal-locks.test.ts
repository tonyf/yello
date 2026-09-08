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
