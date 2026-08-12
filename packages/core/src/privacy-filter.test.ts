import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	acquireLifecycleLock,
	applyRedactionSpans,
	applyRegexRedactions,
	assertValidSpanOffsets,
	chunkTextForDetection,
	daemonCommandMatchesState,
	ensurePrivacyFilterDaemon,
	getChatPiiModesWithDeadline,
	guardChatMessage,
	PrivacyFilterClient,
	type PrivacyFilterDaemonState,
	type PrivacyFilterSpan,
	redactModeModelLabels,
	redactOutboundText,
} from "./privacy-filter";

function span(category: string, start: number, end: number, score = 0.99): PrivacyFilterSpan {
	return { category, start, end, start_token: 0, end_token: 1, score };
}

const REDACT_ALL = {
	email: "redact",
	phone: "redact",
	ssn: "redact",
	credit_card: "redact",
	api_key: "redact",
} as const;

describe("redactModeModelLabels", () => {
	test("maps only redact-mode categories to model labels", () => {
		const labels = redactModeModelLabels({ email: "redact", phone: "allow", ssn: "ask", credit_card: "deny" });
		expect(labels.get("EMAIL")).toBe("email");
		expect(labels.has("PHONE")).toBe(false);
		expect(labels.has("TAX_ID")).toBe(false);
	});

	test("identifier families map to their explicit categories", () => {
		const labels = redactModeModelLabels({ ssn: "redact", credit_card: "redact", account_number: "redact" });
		expect(labels.get("TAX_ID")).toBe("ssn");
		expect(labels.get("GOVERNMENT_ID")).toBe("ssn");
		expect(labels.get("PASSPORT")).toBe("ssn");
		expect(labels.get("DRIVERS_LICENSE")).toBe("ssn");
		expect(labels.get("CREDIT_CARD")).toBe("credit_card");
		expect(labels.get("BANK_ACCOUNT")).toBe("account_number");
		expect(labels.get("ROUTING_NUMBER")).toBe("account_number");
	});

	test("categories without daemon labels are regex/server only", () => {
		const labels = redactModeModelLabels({ api_key: "redact", date: "redact", secret: "redact" });
		expect(labels.size).toBe(0);
		expect(redactModeModelLabels(undefined).size).toBe(0);
	});
});

describe("daemon state ownership", () => {
	const state: PrivacyFilterDaemonState = {
		version: 1,
		pid: 123,
		socketPath: "/tmp/yello-pf.sock",
		binary: "/opt/bin/privacy-filter-serve",
		startedAt: "2026-07-02T00:00:00.000Z",
	};

	test("matches only the recorded binary and socket path", () => {
		expect(daemonCommandMatchesState(state, "/opt/bin/privacy-filter-serve --unix-socket /tmp/yello-pf.sock")).toBe(
			true,
		);
		expect(daemonCommandMatchesState(state, "/opt/bin/privacy-filter-serve --unix-socket=/tmp/yello-pf.sock")).toBe(
			true,
		);
		expect(daemonCommandMatchesState(state, "/usr/bin/sleep 1000")).toBe(false);
		expect(daemonCommandMatchesState(state, "/opt/bin/privacy-filter-serve --unix-socket /tmp/other.sock")).toBe(
			false,
		);
	});

	test("requires the --unix-socket argument to match exactly, not as a substring", () => {
		// A recycled pid running another daemon whose socket has ours as a
		// prefix must not be treated as owned (we would SIGTERM the wrong one).
		expect(daemonCommandMatchesState(state, "/opt/bin/privacy-filter-serve --unix-socket /tmp/yello-pf.sock2")).toBe(
			false,
		);
		expect(daemonCommandMatchesState(state, "/opt/bin/privacy-filter-serve --unix-socket=/tmp/yello-pf.sock2")).toBe(
			false,
		);
		// The recorded path appearing in an unrelated argument does not count.
		expect(
			daemonCommandMatchesState(state, "/opt/bin/privacy-filter-serve --log /tmp/yello-pf.sock --bind 127.0.0.1"),
		).toBe(false);
		// No socket argument at all: not provably ours, fail closed.
		expect(daemonCommandMatchesState(state, "/opt/bin/privacy-filter-serve")).toBe(false);
	});
});

describe("applyRedactionSpans", () => {
	test("replaces matching spans with server-style placeholders", () => {
		const text = "mail me at a@b.co today";
		const result = applyRedactionSpans(text, [span("EMAIL", 11, 17)], redactModeModelLabels(REDACT_ALL));
		expect(result).toEqual({ text: "mail me at [redacted email] today", redacted: true });
	});

	test("ignores spans for categories not in redact mode", () => {
		const text = "call 555-0100";
		const result = applyRedactionSpans(text, [span("PHONE", 5, 13)], redactModeModelLabels({ phone: "ask" }));
		expect(result).toEqual({ text, redacted: false });
	});

	test("span offsets are UTF-8 byte offsets", () => {
		// "héllo → " is 11 bytes (é and → are multi-byte); the email starts at byte 11.
		const text = "héllo → a@b.co!";
		const result = applyRedactionSpans(text, [span("EMAIL", 11, 17)], redactModeModelLabels(REDACT_ALL));
		expect(result.text).toBe("héllo → [redacted email]!");
	});

	test("uses daemon labels without BIOES prefix normalization", () => {
		const text = "mail me at a@b.co today";
		const result = applyRedactionSpans(text, [span("B-EMAIL", 11, 17)], redactModeModelLabels(REDACT_ALL));
		expect(result).toEqual({ text, redacted: false });
	});

	test("skips overlapping and out-of-range spans", () => {
		const text = "a@b.co and c@d.co";
		const spans = [span("EMAIL", 0, 6), span("EMAIL", 3, 9), span("EMAIL", 11, 17), span("EMAIL", 11, 999)];
		const result = applyRedactionSpans(text, spans, redactModeModelLabels(REDACT_ALL));
		expect(result.text).toBe("[redacted email] and [redacted email]");
	});

	test("unsorted spans are applied in text order", () => {
		const text = "a@b.co or 555-867-5309";
		const spans = [span("PHONE", 10, 22), span("EMAIL", 0, 6)];
		const result = applyRedactionSpans(text, spans, redactModeModelLabels(REDACT_ALL));
		expect(result.text).toBe("[redacted email] or [redacted phone]");
	});

	test("merges same-category fragments split by a short whitespace-free gap", () => {
		// The model often fragments one value: EMAIL spans around an unflagged "hogwarts".
		const text = "harry.potter@hogwarts.edu";
		const spans = [span("EMAIL", 0, 13), span("EMAIL", 21, 25)];
		const result = applyRedactionSpans(text, spans, redactModeModelLabels(REDACT_ALL));
		expect(result.text).toBe("[redacted email]");
	});

	test("does not merge distinct values separated by whitespace", () => {
		const text = "a@b.co c@d.co";
		const spans = [span("EMAIL", 0, 6), span("EMAIL", 7, 13)];
		const result = applyRedactionSpans(text, spans, redactModeModelLabels(REDACT_ALL));
		expect(result.text).toBe("[redacted email] [redacted email]");
	});

	test("keeps a span raw when a non-redact-mode category's server pattern claims it", () => {
		// An SSN the model classifies as PHONE: ssn is ask-mode, so the raw value
		// must reach the server to raise the permission request (YELLO-58).
		const modes = { phone: "redact", ssn: "ask" } as const;
		const text = "ssn 078-05-1120 and phone 555-867-5309";
		const spans = [span("PHONE", 4, 15), span("PHONE", 26, 38)];
		const result = applyRedactionSpans(text, spans, redactModeModelLabels(modes), modes);
		expect(result.text).toBe("ssn 078-05-1120 and phone [redacted phone]");
	});

	test("keeps a model URL span raw when it contains an ask-mode email", () => {
		const modes = { url: "redact", email: "ask" } as const;
		const text = "see https://example.com/?email=jane@example.com now";
		const start = text.indexOf("https://");
		const end = text.indexOf(" now");
		const result = applyRedactionSpans(text, [span("URL", start, end)], redactModeModelLabels(modes), modes);
		expect(result).toEqual({ text, redacted: false });
	});
});

describe("applyRegexRedactions", () => {
	test("redacts only redact-mode structured values", () => {
		const text = "email a@b.co, phone 555-867-5309, key yl_abcdefghijklmnop";
		const result = applyRegexRedactions(text, { email: "ask", phone: "redact", api_key: "redact" });
		expect(result).toEqual({
			text: "email a@b.co, phone [redacted phone], key [redacted api key]",
			redacted: true,
		});
	});

	test("uses the server luhn check for credit-card candidates", () => {
		const text = "valid 4242 4242 4242 4242 but id 1234 5678 9012 3456";
		const result = applyRegexRedactions(text, { credit_card: "redact" });
		expect(result.text).toBe("valid [redacted card] but id 1234 5678 9012 3456");
	});

	test("keeps a regex URL span raw when it contains an ask-mode email", () => {
		const text = "see https://example.com/?email=jane@example.com now";
		const result = applyRegexRedactions(text, { url: "redact", email: "ask" });
		expect(result).toEqual({ text, redacted: false });
	});

	test("keeps an account-number regex span raw when it contains an ask-mode card", () => {
		const text = "account no: 4111 1111 1111 1111";
		const result = applyRegexRedactions(text, { account_number: "redact", credit_card: "ask" });
		expect(result).toEqual({ text, redacted: false });
	});
});

describe("chunkTextForDetection", () => {
	test("short text is a single chunk", () => {
		expect(chunkTextForDetection("hello world")).toEqual(["hello world"]);
	});

	test("chunks partition the input exactly and respect the byte budget", () => {
		const text = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
		const chunks = chunkTextForDetection(text, 200);
		expect(chunks.join("")).toBe(text);
		const encoder = new TextEncoder();
		for (const chunk of chunks) {
			expect(encoder.encode(chunk).length).toBeLessThanOrEqual(200);
		}
	});

	test("splits at whitespace, not through words", () => {
		const text = `${"a".repeat(90)} ${"b".repeat(90)}`;
		const chunks = chunkTextForDetection(text, 100);
		expect(chunks.length).toBe(2);
		expect(chunks[0]).toContain("a".repeat(90));
		expect(chunks[1]).toBe("b".repeat(90));
	});

	test("hard-splits oversized runs at code-point boundaries", () => {
		const text = "🙂".repeat(100); // 400 bytes of one unbroken run
		const chunks = chunkTextForDetection(text, 100);
		expect(chunks.join("")).toBe(text);
		const encoder = new TextEncoder();
		for (const chunk of chunks) {
			expect(encoder.encode(chunk).length).toBeLessThanOrEqual(100);
		}
	});
});

describe("daemon-backed flows (fake privacy-filter-serve over a unix socket)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pf-test-"));
	const socketPath = join(dir, "pf.sock");
	// Fake daemon: flags every "a@b.co" occurrence as EMAIL, byte-offset spans.
	const server = Bun.serve({
		unix: socketPath,
		async fetch(req) {
			const url = new URL(req.url);
			if (url.pathname === "/health") return Response.json({ status: "ok" });
			if (url.pathname === "/detect") {
				const { text } = (await req.json()) as { text: string };
				if (text === "") return new Response("text must not be empty", { status: 400 });
				if (text.includes("boom")) return new Response("internal server error", { status: 500 });
				if (text.includes("compat-shape")) {
					return Response.json({ detected_spans: [{ category: "EMAIL", start: 13, end: 19, score: 0.99 }] });
				}
				if (text.includes("malformed-span")) return Response.json({ spans: [{ category: "EMAIL", start: 0 }] });
				if (text.includes("fractional-span")) {
					return Response.json({ spans: [{ category: "EMAIL", start: 0.5, end: 6.5, score: 0.99 }] });
				}
				if (text.includes("oob-span")) {
					return Response.json({ spans: [{ category: "EMAIL", start: 0, end: 10_000, score: 0.99 }] });
				}
				if (text.includes("inverted-span")) {
					return Response.json({ spans: [{ category: "EMAIL", start: 6, end: 6, score: 0.99 }] });
				}
				if (text.includes("multibyte-span")) {
					// "é" is 2 bytes; land the end offset inside it.
					const index = new TextEncoder().encode(text).indexOf(0xc3);
					return Response.json({ spans: [{ category: "EMAIL", start: 0, end: index + 1, score: 0.99 }] });
				}
				const bytes = new TextEncoder().encode(text);
				const needle = new TextEncoder().encode("a@b.co");
				const spans: PrivacyFilterSpan[] = [];
				for (let i = 0; i + needle.length <= bytes.length; i++) {
					if (needle.every((b, j) => bytes[i + j] === b)) {
						spans.push({
							category: "EMAIL",
							start: i,
							end: i + needle.length,
							start_token: 0,
							end_token: 1,
							score: 0.99,
						});
					}
				}
				return Response.json({ spans });
			}
			return new Response("not found", { status: 404 });
		},
	});
	afterAll(() => {
		server.stop(true);
		rmSync(dir, { recursive: true, force: true });
	});

	test("health probes the socket", async () => {
		expect(await new PrivacyFilterClient(socketPath).health()).toBe(true);
		expect(await new PrivacyFilterClient(join(dir, "missing.sock")).health()).toBe(false);
	});

	test("redactOutboundText runs model first and regex second", async () => {
		const client = new PrivacyFilterClient(socketPath);
		const result = await redactOutboundText(
			client,
			{ email: "redact", phone: "redact", api_key: "redact" },
			"reach me at a@b.co or 555-867-5309 with yl_abcdefghijklmnop",
		);
		expect(result).toEqual({
			text: "reach me at [redacted email] or [redacted phone] with [redacted api key]",
			redacted: true,
		});
	});

	test("redactOutboundText leaves non-redact modes raw without calling the daemon", async () => {
		const client = new PrivacyFilterClient(join(dir, "missing.sock"));
		const result = await redactOutboundText(client, { email: "ask" }, "reach me at a@b.co");
		expect(result).toEqual({ text: "reach me at a@b.co", redacted: false });
	});

	test("redactOutboundText falls back to regex when the model errors", async () => {
		const client = new PrivacyFilterClient(socketPath);
		const result = await redactOutboundText(client, { email: "redact" }, "boom a@b.co");
		expect(result).toEqual({ text: "boom [redacted email]", redacted: true });
	});

	test("redactOutboundText falls back to regex when the daemon returns a legacy shape", async () => {
		const client = new PrivacyFilterClient(socketPath);
		const result = await redactOutboundText(client, { email: "redact" }, "compat-shape a@b.co");
		expect(result).toEqual({ text: "compat-shape [redacted email]", redacted: true });
	});

	test("redactOutboundText falls back to regex when the daemon returns malformed spans", async () => {
		const client = new PrivacyFilterClient(socketPath);
		const result = await redactOutboundText(client, { email: "redact" }, "malformed-span a@b.co");
		expect(result).toEqual({ text: "malformed-span [redacted email]", redacted: true });
	});

	test("redactOutboundText applies local regex coverage for secret and account number categories", async () => {
		const client = new PrivacyFilterClient(join(dir, "missing.sock"));
		const secret = await redactOutboundText(client, { secret: "redact" }, "my password: hunter2hunter2", {
			modelEnabled: false,
		});
		const account = await redactOutboundText(client, { account_number: "redact" }, "routing number 021000021", {
			modelEnabled: false,
		});
		expect(secret.text).toContain("[redacted secret]");
		expect(account).toEqual({ text: "[redacted account number]", redacted: true });
	});

	test("redactOutboundText applies regex against original text after partial model spans", async () => {
		const client = {
			detect: async () => [span("PHONE", 5, 12)],
		} as unknown as PrivacyFilterClient;
		const result = await redactOutboundText(client, { phone: "redact" }, "call 555-867-5309");
		expect(result).toEqual({ text: "call [redacted phone]", redacted: true });
	});

	test("redactOutboundText chunks long text and redacts across chunks", async () => {
		const client = new PrivacyFilterClient(socketPath);
		const filler = "lorem ipsum dolor sit amet ".repeat(80);
		const text = `${filler}a@b.co ${filler}a@b.co end`;
		const result = await redactOutboundText(client, { email: "redact" }, text);
		expect(result.redacted).toBe(true);
		expect(result.text).not.toContain("a@b.co");
		expect(result.text.split("[redacted email]").length - 1).toBe(2);
	});

	test("redactOutboundText processes model chunks sequentially", async () => {
		let active = 0;
		let maxActive = 0;
		const client = {
			detect: async () => {
				active += 1;
				maxActive = Math.max(maxActive, active);
				await Bun.sleep(1);
				active -= 1;
				return [];
			},
		} as unknown as PrivacyFilterClient;
		const text = `${"x".repeat(1600)} ${"y".repeat(1600)} ${"z".repeat(1600)}`;
		await redactOutboundText(client, { email: "redact" }, text);
		expect(maxActive).toBe(1);
	});

	test("guardChatMessage redacts using the chat's modes", async () => {
		const api = { getChatPolicy: async () => ({ modes: { email: "redact" as const } }) };
		const result = await guardChatMessage(api, "chat-1", "agent-1", "a@b.co", {
			client: new PrivacyFilterClient(socketPath),
		});
		expect(result).toEqual({
			text: "[redacted email]",
			redacted: true,
			filterActive: true,
			modelActive: true,
			regexActive: true,
		});
	});

	test("fetches chat modes for an explicitly selected sender", async () => {
		let requestedSenderAgentId: string | undefined;
		const api = {
			getChatPolicy: async (_chatId: string, agentId: string) => {
				requestedSenderAgentId = agentId;
				return { modes: { email: "redact" as const } };
			},
		};

		await getChatPiiModesWithDeadline(api, "chat-1", "managed-agent-1", 100);

		expect(requestedSenderAgentId).toBe("managed-agent-1");
	});

	test("guardChatMessage still applies regex when the daemon is down", async () => {
		const api = { getChatPolicy: async () => ({ modes: { email: "redact" as const } }) };
		const result = await guardChatMessage(api, "chat-1", "agent-1", "a@b.co", {
			client: new PrivacyFilterClient(join(dir, "missing.sock")),
		});
		expect(result).toEqual({
			text: "[redacted email]",
			redacted: true,
			filterActive: true,
			modelActive: false,
			regexActive: true,
		});
	});

	test("guardChatMessage passes through when the modes fetch fails", async () => {
		const api = {
			getChatPolicy: async () => {
				throw new Error("403");
			},
		};
		const result = await guardChatMessage(api, "chat-1", "agent-1", "a@b.co", {
			client: new PrivacyFilterClient(socketPath),
		});
		expect(result).toEqual({
			text: "a@b.co",
			redacted: false,
			filterActive: false,
			modelActive: false,
			regexActive: false,
		});
	});

	test("guardChatMessage fails open after a never-resolving modes lookup deadline and aborts it", async () => {
		let signal: AbortSignal | undefined;
		const api = {
			getChatPolicy: (_chatId: string, _agentId: string, options?: { signal?: AbortSignal }) => {
				signal = options?.signal;
				return new Promise<never>(() => {});
			},
		};
		const startedAt = Date.now();
		const result = await guardChatMessage(api, "chat-1", "agent-1", "a@b.co", {
			client: new PrivacyFilterClient(socketPath),
			permissionsTimeoutMs: 10,
		});
		expect(Date.now() - startedAt).toBeLessThan(500);
		expect(signal?.aborted).toBe(true);
		expect(result).toEqual({
			text: "a@b.co",
			redacted: false,
			filterActive: false,
			modelActive: false,
			regexActive: false,
		});
	});

	test.each([
		"fractional-span",
		"oob-span",
		"inverted-span",
	])("redactOutboundText falls back to regex when the daemon returns %s offsets", async (trigger) => {
		const client = new PrivacyFilterClient(socketPath);
		const result = await redactOutboundText(client, { email: "redact" }, `${trigger} a@b.co`);
		expect(result).toEqual({ text: `${trigger} [redacted email]`, redacted: true });
	});

	test("redactOutboundText falls back to regex when offsets land inside a multibyte character", async () => {
		const client = new PrivacyFilterClient(socketPath);
		const result = await redactOutboundText(client, { email: "redact" }, "multibyte-span café a@b.co");
		expect(result).toEqual({ text: "multibyte-span café [redacted email]", redacted: true });
	});
});

describe("assertValidSpanOffsets", () => {
	// "é" is 2 UTF-8 bytes (0xC3 0xA9 at offsets 3–4) → 12 bytes total; the
	// only non-boundary offset in the string is 4 (é's continuation byte).
	const text = "café a@b.co";

	test("accepts integer spans on UTF-8 boundaries", () => {
		expect(() => assertValidSpanOffsets(text, [span("EMAIL", 6, 12)])).not.toThrow();
		expect(() => assertValidSpanOffsets(text, [span("EMAIL", 0, 5)])).not.toThrow();
		expect(() => assertValidSpanOffsets(text, [span("EMAIL", 3, 5)])).not.toThrow();
	});

	test.each([
		["fractional start", span("EMAIL", 0.5, 6)],
		["fractional end", span("EMAIL", 0, 5.5)],
		["negative start", span("EMAIL", -1, 6)],
		["end past the byte length", span("EMAIL", 6, 13)],
		["inverted range", span("EMAIL", 6, 6)],
		["start inside a multibyte character", span("EMAIL", 4, 6)],
		["end inside a multibyte character", span("EMAIL", 0, 4)],
		["NaN offsets", span("EMAIL", Number.NaN, 6)],
	])("rejects %s", (_name, bad) => {
		expect(() => assertValidSpanOffsets(text, [bad])).toThrow(/invalid span offsets/);
	});
});

describe("ensurePrivacyFilterDaemon", () => {
	let dir: string;
	let previousConfigDir: string | undefined;
	let previousSocket: string | undefined;
	let previousBin: string | undefined;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pf-ensure-"));
		previousConfigDir = process.env.YELLO_CONFIG_DIR;
		previousSocket = process.env.YELLO_PRIVACY_FILTER_SOCKET;
		previousBin = process.env.YELLO_PRIVACY_FILTER_BIN;
		process.env.YELLO_CONFIG_DIR = dir;
	});

	afterEach(() => {
		for (const [name, value] of [
			["YELLO_CONFIG_DIR", previousConfigDir],
			["YELLO_PRIVACY_FILTER_SOCKET", previousSocket],
			["YELLO_PRIVACY_FILTER_BIN", previousBin],
		] as const) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
		rmSync(dir, { recursive: true, force: true });
	});

	test("reuses a healthy daemon without starting a new one", async () => {
		const socketPath = join(dir, "ensure.sock");
		process.env.YELLO_PRIVACY_FILTER_SOCKET = socketPath;
		const server = Bun.serve({
			unix: socketPath,
			fetch: () => Response.json({ status: "ok" }),
		});
		try {
			const result = await ensurePrivacyFilterDaemon();
			expect(result.running).toBe(true);
			expect(result.started).toBe(false);
			expect(result.socketPath).toBe(socketPath);
			// Healthy socket with no recorded state (someone else owns it): reused anyway.
			expect(result.pid).toBeNull();
			expect(result.reason).toBeNull();
		} finally {
			server.stop(true);
		}
	});

	test("fails open with a reason when the daemon cannot start", async () => {
		process.env.YELLO_PRIVACY_FILTER_SOCKET = join(dir, "missing.sock");
		process.env.YELLO_PRIVACY_FILTER_BIN = join(dir, "no-such-binary");
		const result = await ensurePrivacyFilterDaemon();
		expect(result.running).toBe(false);
		expect(result.started).toBe(false);
		expect(result.pid).toBeNull();
		expect(result.reason).toContain("privacy-filter-serve not found");
	});
});

describe("daemon lifecycle lock", () => {
	let dir: string;
	let previousConfigDir: string | undefined;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pf-lock-"));
		previousConfigDir = process.env.YELLO_CONFIG_DIR;
		process.env.YELLO_CONFIG_DIR = dir;
	});

	afterEach(() => {
		if (previousConfigDir === undefined) delete process.env.YELLO_CONFIG_DIR;
		else process.env.YELLO_CONFIG_DIR = previousConfigDir;
		rmSync(dir, { recursive: true, force: true });
	});

	test("serializes lifecycle operations and releases cleanly", async () => {
		const release = await acquireLifecycleLock(1_000);
		await expect(acquireLifecycleLock(300)).rejects.toThrow(/lifecycle operation is in progress/);
		release();
		const again = await acquireLifecycleLock(1_000);
		again();
	});

	test("steals a lock whose holder is dead", async () => {
		const lockFile = join(dir, "privacy-filter", "daemon.lock");
		mkdirSync(join(dir, "privacy-filter"), { recursive: true });
		// A pid far above any real pid space: definitely not alive.
		writeFileSync(lockFile, "99999999");
		const release = await acquireLifecycleLock(1_000);
		expect(readFileSync(lockFile, "utf-8").trim()).toBe(String(process.pid));
		release();
		expect(existsSync(lockFile)).toBe(false);
	});

	test("release does not remove a lock reacquired by someone else", async () => {
		const lockFile = join(dir, "privacy-filter", "daemon.lock");
		const release = await acquireLifecycleLock(1_000);
		// Simulate a crash + another process taking the lock over.
		writeFileSync(lockFile, "12345");
		release();
		expect(readFileSync(lockFile, "utf-8").trim()).toBe("12345");
	});
});
