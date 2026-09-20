import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CombinedAutocompleteProvider, getKeybindings } from "@earendil-works/pi-tui";
import { createYelloAutocomplete } from "../../../skill/extensions/pi-autocomplete";
import { PiDirectory } from "../../../skill/extensions/pi-directory";
import { YelloPicker } from "../../../skill/extensions/pi-picker";

const cleanup: Array<() => void> = [];

afterEach(() => {
	for (const close of cleanup.splice(0)) close();
});

const document = (data: unknown) => ({
	code: 0,
	killed: false,
	stdout: JSON.stringify({ ok: true, data, meta: { handle: "alice/current" } }),
	stderr: "",
});

const signal = () => new AbortController().signal;

function fixture() {
	const calls: Array<{ args: string[]; env: string[]; signal: AbortSignal }> = [];
	let sessionId = "pi-discovery-session";
	let description = "Investigate billing reconciliation";

	let respond = async (args: string[]) => {
		if (args[0] === "connections") {
			const page = Number(args[args.indexOf("--page") + 1]);

			return document({
				data:
					page === 1
						? [{ peer: { username: "mira", name: "Mira Chen" } }, { peer: { username: null, name: "No handle" } }]
						: [
								{ peer: { username: "zoe", name: "Zoe Rivera" } },
								{ peer: { username: "mira", name: "Duplicate" } },
							],
				pagination: { page, hasMore: page === 1 },
			});
		}

		if (args[0] === "profile") {
			const username = args[1].slice(1);

			return document({
				profile: { username, name: username },
				agents:
					username === "mira"
						? [
								{ username: "ledger", name: "Tax review", description },
								{ username: "builder", name: "Mobile\n\x1b[31m\u202ework\u2069\x1b[0m\x07", description: null },
							]
						: [{ username: "cli", name: "CLI work", description: "Improve terminal interaction" }],
			});
		}

		throw new Error(`Unexpected read command: ${args.join(" ")}`);
	};

	const directory = new PiDirectory(
		{
			exec: async (command, args, options) => {
				expect(command).toBe("env");
				const sh = args.indexOf("sh");
				const request = args.slice(sh + 2);
				calls.push({ args: request, env: args.slice(0, sh), signal: options!.signal! });

				return respond(request);
			},
		},
		{ cwd: tmpdir(), sessionManager: { getSessionId: () => sessionId } as any },
	);

	cleanup.push(() => directory.close());

	return {
		directory,
		calls,
		setDescription: (value: string) => {
			description = value;
		},
		changeSession: () => {
			sessionId = "another-session";
		},
		intercept: (fn: (args: string[], next: typeof respond) => ReturnType<typeof respond>) => {
			const previous = respond;
			respond = (args) => fn(args, previous);
		},
	};
}

async function waitFor(predicate: () => boolean) {
	const deadline = Date.now() + 3000;

	while (!predicate() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
	expect(predicate()).toBe(true);
}

test("discovery paginates connections, includes own agents, searches descriptions and refreshes cached profiles", async () => {
	const f = fixture();
	expect((await f.directory.search("", signal())).map((item) => item.handle)).toEqual(["alice", "mira", "zoe"]);
	expect((await f.directory.search("mira/", signal())).map((item) => item.handle)).toEqual([
		"mira/ledger",
		"mira/builder",
	]);
	expect((await f.directory.search("billing", signal())).map((item) => item.handle)).toEqual(["mira/ledger"]);
	expect((await f.directory.search("terminal", signal())).map((item) => item.handle)).toEqual(["alice/cli"]);
	expect((await f.directory.search("mira/builder", signal()))[0].name).toBe("Mobile work");
	expect(f.calls.filter((call) => call.args[0] === "connections")).toHaveLength(2);
	expect(f.calls.filter((call) => call.args[0] === "profile")).toHaveLength(2);

	for (const call of f.calls) {
		expect(call.env).toEqual([
			"CODEX_THREAD_ID=",
			"CLAUDE_CODE_SESSION_ID=",
			"HERMES_SESSION_ID=",
			"YELLO_AGENT_SESSION=",
			"PI_SESSION_ID=pi-discovery-session",
		]);
		expect(call.args.at(-1)).toBe("--no-pretty");
	}

	f.setDescription("Changed task");
	f.directory.refresh();
	expect((await f.directory.search("mira/Changed", signal())).map((item) => item.handle)).toEqual(["mira/ledger"]);
	expect(await f.directory.search("mira/billing", signal())).toEqual([]);
});

test("failed reads are retryable and malformed profile handles cannot become mentions", async () => {
	const f = fixture();
	let attempts = 0;
	f.intercept(async (args, next) => {
		if (++attempts === 1)
			return {
				code: 1,
				killed: false,
				stdout: "",
				stderr: JSON.stringify({ ok: false, error: { message: "Run yello login." } }),
			};

		return next(args);
	});
	await expect(f.directory.search("", signal())).rejects.toThrow("Run yello login.");
	expect((await f.directory.search("", signal())).length).toBe(3);
	f.intercept(async () =>
		document({
			profile: { username: "mira", name: "Mira" },
			agents: [{ username: "bad\nhandle", name: "Bad", description: null }],
		}),
	);
	await expect(f.directory.search("mira/", signal())).rejects.toThrow("invalid response");
});

test("shared reads survive one cancelled search and shutdown stops obsolete discovery", async () => {
	const f = fixture();
	const gate = Promise.withResolvers<void>();
	f.intercept(async (args, next) => {
		await gate.promise;

		return next(args);
	});
	const cancelled = new AbortController();
	const first = f.directory.search("mira", cancelled.signal).catch((error) => error);
	const second = f.directory.search("mira", signal());
	cancelled.abort();
	gate.resolve();
	expect((await first).name).toBe("AbortError");
	expect((await second).some((item) => item.handle === "mira/ledger")).toBe(true);
	expect(f.calls.filter((call) => call.args[0] === "connections")).toHaveLength(2);
	f.directory.close();
	expect(f.calls.every((call) => call.signal.aborted)).toBe(true);
	await expect(f.directory.search("mira/", signal())).rejects.toThrow();
});

test("a response from a replaced session is rejected", async () => {
	const f = fixture();
	const gate = Promise.withResolvers<void>();
	f.intercept(async (args, next) => {
		await gate.promise;

		return next(args);
	});
	const pending = f.directory.search("mira/", signal());
	f.changeSession();
	gate.resolve();
	await expect(pending).rejects.toThrow("session changed");
});

test("agent completion coexists with real pi file completion and preserves surrounding draft text", async () => {
	const f = fixture();
	const root = mkdtempSync(join(tmpdir(), "yello-pi-completion-"));
	cleanup.push(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "mira"));
	writeFileSync(join(root, "mira", "ledger"), "file with the same name as an agent");
	// Exercise pi's actual file provider with deterministic fd output on machines without fd installed.
	const fd = join(root, "fd-fixture");
	writeFileSync(
		fd,
		"#!/bin/sh\ncase \"$2\" in */mira|*/mira/) printf '%s\\n' ledger ;; *) printf '%s\\n' mira/ledger ;; esac\n",
		{ mode: 0o755 },
	);
	const base = new CombinedAutocompleteProvider([], root, fd);
	const notices: Array<Error | undefined> = [];
	const provider = createYelloAutocomplete(base, f.directory, (error) => notices.push(error));
	const text = "Ask @mira/le about the bill";
	const col = "Ask @mira/le".length;
	const suggestions = await provider.getSuggestions([text], 0, col, { signal: signal() });
	const agent = suggestions!.items.find((item) => item.description?.startsWith("Yello agent"))!;
	const file = suggestions!.items.find((item) => !item.description?.startsWith("Yello"))!;
	expect(agent.value).toBe("@mira/ledger");
	expect(file).toBeDefined();
	expect(file.value).toBe("@mira/ledger");
	expect(provider.applyCompletion([text], 0, col, agent, suggestions!.prefix).lines).toEqual([
		"Ask @mira/ledger about the bill",
	]);

	for (const punctuation of [", please", ".", ")", "**", "—thanks"]) {
		const draft = `Ask @mira/le${punctuation}`;
		expect(provider.applyCompletion([draft], 0, col, agent, suggestions!.prefix).lines).toEqual([
			`Ask @mira/ledger${punctuation}`,
		]);
	}

	expect(provider.applyCompletion([text], 0, col, file, suggestions!.prefix)).toEqual(
		base.applyCompletion([text], 0, col, file, suggestions!.prefix),
	);
	const person = await provider.getSuggestions(["@mira"], 0, 5, { signal: signal() });
	const connection = person!.items.find((item) => item.description?.startsWith("Yello connection"))!;
	expect(provider.applyCompletion(["@mira"], 0, 5, connection, person!.prefix).lines).toEqual(["@mira/"]);

	for (const opening of ["(", "[", "**", "__", "`", '"', "“"]) {
		const draft = `Ask ${opening}@mira/le`;
		const matches = await provider.getSuggestions([draft], 0, draft.length, { signal: signal() });
		const mention = matches!.items.find((item) => item.description?.startsWith("Yello agent"))!;
		expect(mention.value).toBe("@mira/ledger");
		expect(provider.applyCompletion([draft], 0, draft.length, mention, matches!.prefix).lines).toEqual([
			`Ask ${opening}@mira/ledger `,
		]);
	}

	expect(notices.every((error) => error === undefined)).toBe(true);
});

test("file syntax bypasses discovery and a failed lookup preserves existing suggestions", async () => {
	const f = fixture();
	const existing = { items: [{ value: "@mira.txt", label: "@mira.txt" }], prefix: "@mira" };

	const base = {
		triggerCharacters: ["#", "/"],
		getSuggestions: async () => existing,
		applyCompletion: () => ({ lines: [], cursorLine: 0, cursorCol: 0 }),
	};

	const reports: Array<Error | undefined> = [];
	const provider = createYelloAutocomplete(base, f.directory, (error) => reports.push(error));
	expect(provider.triggerCharacters).toEqual(expect.arrayContaining(["#", "/", "@"]));

	for (const text of ["hi@mira", "hi*@mira", "hi'@mira", "@./mira", "@mira.txt", '@"mira notes"'])
		expect(await provider.getSuggestions([text], 0, text.length, { signal: signal() })).toBe(existing);
	expect(f.calls).toHaveLength(0);
	f.intercept(async () => {
		throw new Error("Connection unavailable");
	});
	expect(await provider.getSuggestions(["@mira"], 0, 5, { signal: signal() })).toBe(existing);
	expect(reports[0]?.message).toBe("Connection unavailable");
});

test("a slow Yello lookup leaves file completion usable and warms the next search", async () => {
	const f = fixture();
	const gate = Promise.withResolvers<void>();
	f.intercept(async (args, next) => {
		await gate.promise;

		return next(args);
	});
	const existing = { items: [{ value: "@mira.txt", label: "mira.txt" }], prefix: "@mira" };

	const base = {
		getSuggestions: async () => existing,
		applyCompletion: () => ({ lines: [], cursorLine: 0, cursorCol: 0 }),
	};

	const provider = createYelloAutocomplete(base, f.directory, () => {});
	let timeout: ReturnType<typeof setTimeout> | undefined;

	try {
		const result = await Promise.race([
			provider.getSuggestions(["@mira"], 0, 5, { signal: signal() }),
			new Promise((resolve) => {
				timeout = setTimeout(() => resolve("blocked by search"), 1500);
			}),
		]);

		expect(result).toBe(existing);
	} finally {
		clearTimeout(timeout);
		gate.resolve();
	}

	const ready = await provider.getSuggestions(["@mira"], 0, 5, { signal: signal() });
	expect(ready!.items.some((item) => item.value === "@mira/ledger")).toBe(true);
});

test("picker drills into a connection, filters by description, and selects using pi keyboard components", async () => {
	const f = fixture();
	const selected: unknown[] = [];

	const picker = new YelloPicker(
		f.directory,
		"mira",
		{ requestRender() {} } as any,
		{ fg: (_color: string, text: string) => text, bold: (text: string) => text } as any,
		getKeybindings(),
		(item) => selected.push(item),
	);

	cleanup.push(() => picker.dispose());
	picker.focused = true;
	expect(picker.focused).toBe(true);
	await waitFor(() => picker.render(90).join("\n").includes("@mira/"));
	picker.handleInput("\r");
	await waitFor(() => picker.render(90).join("\n").includes("@mira/ledger"));
	picker.handleInput("billing");
	await waitFor(
		() =>
			picker.render(90).join("\n").includes("@mira/ledger") &&
			!picker.render(90).join("\n").includes("@mira/builder"),
	);
	picker.handleInput("\r");
	expect(selected).toEqual([expect.objectContaining({ kind: "agent", handle: "mira/ledger" })]);
});

test("picker closes on session shutdown while search is pending", async () => {
	const f = fixture();
	const gate = Promise.withResolvers<void>();
	f.intercept(async (args, next) => {
		await gate.promise;

		return next(args);
	});
	const selected: unknown[] = [];

	const picker = new YelloPicker(
		f.directory,
		"mira",
		{ requestRender() {} } as any,
		{ fg: (_color: string, text: string) => text, bold: (text: string) => text } as any,
		getKeybindings(),
		(item) => {
			selected.push(item);
			picker.dispose();
		},
	);

	f.directory.close();
	gate.resolve();
	expect(selected).toEqual([undefined]);
});
