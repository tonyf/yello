import { expect, test } from "bun:test";
import { CodexAdapter, classifyTurnStart } from "./codex";
import { CodexRpcError } from "./codex-rpc";
import { MAX_CONTENT_CHARS, MAX_OFFERS, OUTPUT_RESERVE_MS, REOFFER_MS, SETTLEMENT_BUDGET_MS } from "./constants";
import { ControlledAdapter } from "./fixtures/controlled-adapter";
import { fakeCodexServer } from "./fixtures/fake-codex-server";
import {
	attempt,
	baseline,
	chatId,
	deadline,
	enqueue,
	fences,
	fixture,
	selected,
	selector,
	transition,
} from "./fixtures/journal";
import { present } from "./offer";

function connected() {
	const f = fixture();
	const r = selected(f.journal);
	const a = attempt(f.journal, r);
	baseline(f.journal, r, a);
	enqueue(f.journal, r, a);
	const c = f.journal.connect(r.id, a, "codex", 11, deadline());
	if (!c) throw new Error("Expected connection");
	const adapter = new ControlledAdapter(f.journal);
	const presenter = {
		kind: "message" as const,
		receiver: r,
		adapter,
		fences: { ...a, connectionGeneration: c.generation },
		deadline: deadline(),
		now: 20,
	};
	return { ...f, r, a, c, adapter, presenter };
}

test("fake adapter observes offered row at submit and success records turn ID", async () => {
	const { journal: j, r, adapter, presenter } = connected();
	const result = await present(j, r.id, presenter);
	expect(result).toMatchObject({ settled: true, result: { kind: "success", turnId: "controlled-turn" } });
	expect(adapter.submitted).toHaveLength(1);
	expect(j.head(r.id, deadline())).toMatchObject({
		phase: "offered",
		offers: 1,
		offer: { turnId: "controlled-turn" },
	});
});

test.each([
	"ownership loss",
	"rotation",
	"transfer",
	"ack",
	"resolve",
	"connection replacement",
] as const)("adapter settle is a no-op after %s and suppresses status writes", async (change) => {
	const { journal: j, raw, r, a, adapter, presenter } = connected();
	adapter.behavior = "block";
	const pending = present(j, r.id, presenter);
	const submission = await adapter.waitForSubmit();
	if (change === "ownership loss") j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
	if (change === "connection replacement") j.connect(r.id, a, "codex", 21, deadline());
	if (change === "ack") j.ack(selector(r, submission.batchId), 21, deadline());
	if (change === "rotation") {
		// A callback from an older reservation must remain harmless after a later lifecycle commit.
		raw.query("UPDATE assignment SET revision='rotated' WHERE context_key=?").run(r.context_key);
		raw.query("UPDATE receiver SET assignment_revision='rotated',endpoint_epoch=endpoint_epoch+1 WHERE id=?").run(
			r.id,
		);
	}
	if (change === "transfer") {
		raw.query("UPDATE inbox SET phase='queued',offers=0,offer=NULL WHERE receiver_id=?").run(r.id);
		const to = selected(j, "codex:two");
		j.route({ contextKey: r.context_key, revision: r.assignment_revision, chatId, to: to.id }, deadline());
	}
	if (change === "resolve") {
		const t = transition(j, r, "preference", { preference: "paused" });
		j.enter(r.context_key, t, deadline());
		j.releaseEndpoint(r.endpoint_key, a.owner, deadline());
		j.finalize(r.context_key, t.id, t.sourceRevision, 22, deadline());
		const lock = j.acquireEndpoint(r.id, r.assignment_revision, "maintenance", 23, deadline());
		j.resolve(selector(r, submission.batchId), lock.owner, "received", 24, deadline());
	}
	const before = j.statusInputs(deadline());
	adapter.release();
	expect(await pending).toMatchObject({ settled: false, result: undefined });
	expect(j.statusInputs(deadline())).toEqual(before);
});

test("-32001 rolls back without consuming message budget and restores an uncertain reoffer snapshot", async () => {
	const { journal: j, r, adapter, presenter } = connected();
	adapter.behavior = { code: -32001, message: "overloaded" };
	expect(await present(j, r.id, presenter)).toMatchObject({
		settled: true,
		result: { kind: "rejected", failure: { code: "-32001", disposition: "retry" } },
	});
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "queued", offers: 0, offer: null });
	adapter.behavior = "uncertain";
	await present(j, r.id, presenter);
	const previous = j.head(r.id, deadline());
	adapter.behavior = { code: -32001, message: "overloaded" };
	await present(j, r.id, { ...presenter, now: presenter.now + REOFFER_MS });
	expect(j.head(r.id, deadline())).toEqual(previous);
});

test("uncertain submission keeps the offered head and blocks a competing hook", async () => {
	const { journal: j, r, adapter, presenter } = connected();
	adapter.behavior = "uncertain";
	await present(j, r.id, presenter);
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "offered", offers: 1, offer: { uncertain: true } });
	expect(j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, presenter.now + 1, deadline())).toBeNull();
});

test("content_too_large does not reserve or invoke the adapter", async () => {
	const { journal: j, raw, r, adapter, presenter } = connected();
	const revision = "r".repeat(MAX_CONTENT_CHARS);
	raw.query("UPDATE assignment SET revision=? WHERE context_key=?").run(revision, r.context_key);
	raw.query("UPDATE receiver SET assignment_revision=? WHERE id=?").run(revision, r.id);
	raw.query("UPDATE connection SET assignment_revision=? WHERE receiver_id=?").run(revision, r.id);
	await expect(
		present(j, r.id, { ...presenter, fences: { ...presenter.fences, assignmentRevision: revision } }),
	).rejects.toMatchObject({ code: "content_too_large" });
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "queued", offers: 0, offer: null });
	expect(adapter.submitted).toEqual([]);
});

test("compact envelope fallback is rendered inside reservation from the current row", async () => {
	const { journal: j, raw, r, adapter, presenter } = connected();
	const generation = `2026-09-07T00:00:00.${"1".repeat(MAX_CONTENT_CHARS)}Z`;
	raw.query("UPDATE inbox SET generation=?,batch=json_set(batch,'$.source.generation',?) WHERE receiver_id=?").run(
		generation,
		generation,
		r.id,
	);
	await present(j, r.id, presenter);
	const presentation = adapter.submitted[0];
	if (!presentation) throw new Error("Expected presentation");
	expect(presentation.content.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS);
	expect(JSON.parse(presentation.content)).not.toHaveProperty("generation");
	expect(j.head(r.id, deadline())).toMatchObject({ phase: "offered", offers: 1 });
});

test("hook reserve never presents a probe or touches the connection", () => {
	const { journal: j, r, c } = connected();
	const before = j.connection(r.id, deadline());
	const message = j.reserve({ receiverId: r.id, fences: fences(r), via: "hook", event: "Stop" }, 21, deadline());
	expect(message?.offer.via).toBe("hook");
	expect(message?.content).toContain('"type":"yello.delivery"');
	if (!message) throw new Error("Expected message");
	j.ack(selector(r, message.batchId), 22, deadline());
	expect(j.reserve({ receiverId: r.id, fences: fences(r), via: "hook" }, 23, deadline())).toBeNull();
	expect(j.connection(r.id, deadline())).toEqual(before);
	expect(c.probe).toBeNull();
});

test("probe ack before adapter settle survives and requires exact probe identifier", async () => {
	const { journal: j, r, c, adapter, presenter } = connected();
	adapter.behavior = "block";
	const pending = present(j, r.id, { ...presenter, kind: "probe" });
	await adapter.waitForSubmit();
	expect(() => j.ack({ ...selector(r, "probe-wrong"), connectionGeneration: c.generation }, 21, deadline())).toThrow(
		expect.objectContaining({ code: "batch_mismatch" }),
	);
	j.ack({ ...selector(r, `probe-${c.generation}`), connectionGeneration: c.generation }, 21, deadline());
	adapter.release({ kind: "rejected" });
	expect(await pending).toMatchObject({ settled: false });
	expect(j.connection(r.id, deadline())).toMatchObject({ verified_at: 21, probe: null });
});

test("-32001 rolls back probe budget and exhaustion leaves messages flowing through the adapter", async () => {
	const { journal: j, r, adapter, presenter } = connected();
	adapter.behavior = { code: -32001, message: "overloaded" };
	expect(await present(j, r.id, { ...presenter, kind: "probe" })).toMatchObject({
		settled: true,
		result: { kind: "rejected" },
	});
	expect(j.connection(r.id, deadline())).toMatchObject({ probe: null, probe_offers: 0 });
	adapter.behavior = "success";
	for (let index = 0; index < MAX_OFFERS; index++)
		expect(
			await present(j, r.id, { ...presenter, kind: "probe", now: presenter.now + index * REOFFER_MS }),
		).toMatchObject({
			settled: true,
		});
	expect(
		await present(j, r.id, { ...presenter, kind: "probe", now: presenter.now + MAX_OFFERS * REOFFER_MS }),
	).toBeNull();
	expect(await present(j, r.id, { ...presenter, now: presenter.now + MAX_OFFERS * REOFFER_MS })).toMatchObject({
		settled: true,
	});
	expect(adapter.submitted.at(-1)?.kind).toBe("message");
	expect(j.connection(r.id, deadline())?.verified_at).toBeNull();
});

test.each([
	false,
	true,
])("actual disconnect invalidates only the captured generation, replacement already created: %s", async (replaceFirst) => {
	const { journal: j, r, a, c, presenter } = connected();
	const server = fakeCodexServer();
	const disconnected = Promise.withResolvers<boolean>();
	const adapter = CodexAdapter.forSocket("one", server.path, undefined, () => {
		disconnected.resolve(j.deactivate(r.id, c.generation, a.owner, deadline()));
	});
	let nextAdapter: CodexAdapter | undefined;
	try {
		await present(j, r.id, { ...presenter, kind: "probe", adapter });
		j.ack({ ...selector(r, `probe-${c.generation}`), connectionGeneration: c.generation }, 21, deadline());
		expect(j.connection(r.id, deadline())?.verified_at).toBe(21);
		let replacement = replaceFirst ? j.connect(r.id, a, "codex", 22, deadline()) : null;
		server.disconnect();
		expect(await disconnected.promise).toBe(!replaceFirst);
		await expect(adapter.ready()).rejects.toMatchObject({ code: "codex_unavailable" });
		expect(server.requests.filter(({ method }) => method === "initialize")).toHaveLength(1);
		if (!replacement) replacement = j.connect(r.id, a, "codex", 22, deadline());
		if (!replacement) throw new Error("Expected replacement");
		const { generation } = replacement;
		expect(j.connection(r.id, deadline())).toMatchObject({ generation, active: 1, verified_at: null });
		nextAdapter = CodexAdapter.forSocket("one", server.path, undefined, () => {
			j.deactivate(r.id, generation, a.owner, deadline());
		});
		await nextAdapter.ready();
		expect(
			await present(j, r.id, {
				...presenter,
				kind: "probe",
				adapter: nextAdapter,
				fences: { ...a, connectionGeneration: generation },
			}),
		).toMatchObject({ settled: true });
		j.ack({ ...selector(r, `probe-${generation}`), connectionGeneration: generation }, 23, deadline());
		expect(j.connection(r.id, deadline())).toMatchObject({ generation, active: 1, verified_at: 23 });
		expect(server.requests.filter(({ method }) => method === "initialize")).toHaveLength(2);
	} finally {
		await adapter.close();
		await nextAdapter?.close();
		server.close();
	}
});

test.each([
	{ kind: "message", rejection: false },
	{ kind: "probe", rejection: false },
	{ kind: "message", rejection: true },
	{ kind: "probe", rejection: true },
] as const)("$kind settles after deadline-bound native work, late rejection: $rejection", async ({
	kind,
	rejection,
}) => {
	const { journal: j, r, adapter, presenter } = connected();
	// Rejection restores the message snapshot or clears the probe while restoring its budget.
	adapter.behavior = "uncertain";
	await present(j, r.id, { ...presenter, kind });
	const previous = kind === "message" ? j.head(r.id, deadline()) : j.connection(r.id, deadline());
	adapter.behavior = "block";
	adapter.release();
	const operationDeadline = performance.now() + OUTPUT_RESERVE_MS + SETTLEMENT_BUDGET_MS + 100;
	const running = present(j, r.id, {
		...presenter,
		kind,
		now: presenter.now + REOFFER_MS,
		deadline: operationDeadline,
	});
	await adapter.waitForSubmit();
	if (rejection) {
		await Bun.sleep(80);
		adapter.release(classifyTurnStart({ kind: "error", error: new CodexRpcError(-32001, "late overload") }));
	}
	expect(await running).toMatchObject({
		settled: true,
		result: rejection
			? { kind: "rejected", failure: { code: "-32001", disposition: "retry" } }
			: { kind: "uncertain" },
	});
	expect(performance.now()).toBeLessThan(operationDeadline - OUTPUT_RESERVE_MS);
	const after = kind === "message" ? j.head(r.id, deadline()) : j.connection(r.id, deadline());
	if (rejection && kind === "message") expect(after).toEqual(previous);
	else if (rejection) expect(after).toMatchObject({ probe: null, probe_offers: 1 });
	else if (kind === "message")
		expect(after).toMatchObject({ phase: "offered", offers: 2, offer: { uncertain: true } });
	else expect(after).toMatchObject({ probe_offers: 2, probe: { uncertain: true } });
});

test("a changed parent after readiness cannot reserve a message", async () => {
	const f = connected();
	const adapter = new ControlledAdapter(f.journal);
	await expect(
		present(f.journal, f.r.id, {
			kind: "message",
			fences: f.a,
			adapter,
			deadline: deadline(),
			beforeReserve: () => {
				throw new Error("Parent changed");
			},
		}),
	).rejects.toThrow("Parent changed");
	expect(f.journal.head(f.r.id, deadline())?.phase).toBe("queued");
	expect(adapter.submitted).toEqual([]);
});

for (const method of ["thread/read", "turn/start"]) {
	test(`same-generation disconnect during post-reservation ${method} settles after a timed daemon restart`, async () => {
		const { CodexRpc } = await import("./codex-rpc");
		const f = connected();
		let server = fakeCodexServer();
		const adapter = new CodexAdapter("one", (notify, disconnected) =>
			CodexRpc.connect(server.path, notify, (error) => {
				f.journal.deactivate(f.r.id, f.c.generation, f.a.owner, deadline());
				disconnected(error);
			}),
		);
		try {
			await adapter.ready();
			server.behaviors.set(method, [{ kind: "block" }]);
			const before = server.requests.length;
			const pending = present(f.journal, f.r.id, { ...f.presenter, adapter });
			const until = performance.now() + 5000;
			while (
				!server.requests.slice(before).some((request) => request.method === method) &&
				performance.now() < until
			)
				await Bun.sleep(10);
			expect(server.requests.slice(before).some((request) => request.method === method)).toBe(true);
			expect(f.journal.head(f.r.id, deadline())?.phase).toBe("offered");
			server.close();
			server = fakeCodexServer();
			expect(await pending).toMatchObject({
				settled: true,
				result: { kind: method === "thread/read" ? "rejected" : "uncertain" },
			});
			expect(f.journal.head(f.r.id, deadline())).toMatchObject(
				method === "thread/read"
					? { phase: "queued", offers: 0, offer: null }
					: { phase: "offered", offers: 1, offer: { uncertain: true } },
			);
			expect(f.journal.connection(f.r.id, deadline())?.active).toBe(0);
			const next = CodexAdapter.forSocket("one", server.path);
			try {
				expect(await next.ready()).toBe(true);
				const replacement = f.journal.connect(f.r.id, f.a, "codex", Date.now(), deadline());
				expect(replacement?.generation).not.toBe(f.c.generation);
			} finally {
				await next.close();
			}
		} finally {
			await adapter.close();
			server.close();
		}
	});
}
