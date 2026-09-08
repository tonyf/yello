import { expect, test } from "bun:test";
import { attempt, baseline, deadline, enqueue, fences, fixture, selected, transition } from "./fixtures/journal";
import { Offer } from "./schemas";

test.each([
	{ event: ["Stop"] },
	{ at: Number.POSITIVE_INFINITY },
	{ at: Number.NaN },
	{ bindingRevision: Number.NEGATIVE_INFINITY },
	{ event: "unrecognized" },
])("offer schema rejects malformed stored fields %j", (fields) => {
	expect(
		Offer.safeParse({
			offerId: "id",
			via: "hook",
			at: 1,
			assignmentRevision: "revision",
			endpointEpoch: 1,
			routeRevision: 1,
			...fields,
		}).success,
	).toBe(false);
});

test.each([
	"endpoint",
	"failure",
	"transition",
	"batch",
	"offer",
	"probe",
] as const)("malformed stored %s is journal_unavailable", (column) => {
	const { journal: j, raw } = fixture();
	const r = selected(j);
	const a = attempt(j, r);
	baseline(j, r, a);
	enqueue(j, r, a);
	const offer = j.reserve(
		{ receiverId: r.id, fences: fences(r), via: "hook", render: () => "content" },
		10,
		deadline(),
	);
	if (!offer) throw new Error("Expected offer");
	if (column === "endpoint") raw.query("UPDATE receiver SET endpoint='[]' WHERE id=?").run(r.id);
	if (column === "failure")
		raw.query("UPDATE receiver SET failure=? WHERE id=?").run(
			'{"code":"bad","message":"bad","at":1e999,"subsystem":"push","endpointEpoch":1}',
			r.id,
		);
	if (column === "batch") raw.query("UPDATE inbox SET batch='{}' WHERE receiver_id=?").run(r.id);
	if (column === "offer")
		raw.query("UPDATE inbox SET offer=? WHERE receiver_id=?").run(
			JSON.stringify(offer.offer).replace('"at":10', '"at":1e999'),
			r.id,
		);
	if (column === "probe") {
		j.connect(r.id, a, "codex", 11, deadline());
		raw.query("UPDATE connection SET probe='{}' WHERE receiver_id=?").run(r.id);
	}
	if (column === "transition") {
		const t = transition(j, r, "preference", { preference: "paused" });
		j.enter(r.context_key, t, deadline());
		raw.query("UPDATE assignment SET transition='{}' WHERE context_key=?").run(r.context_key);
	}
	expect(() => j.statusInputs(deadline())).toThrow(expect.objectContaining({ code: "journal_unavailable" }));
});
