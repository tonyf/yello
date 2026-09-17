// Run under Node to verify the package, CLI subprocesses, command dispatch, and real pi UI components.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { CombinedAutocompleteProvider, Editor, getKeybindings, stripTerminalSequences } from "@earendil-works/pi-tui";

const root = mkdtempSync(join(tmpdir(), "yello-pi-discovery-"));

const agentDir = join(root, "agent");

const packageDir = join(root, "package");

mkdirSync(agentDir);

cpSync(fileURLToPath(new URL("../../../../skill", import.meta.url)), packageDir, { recursive: true });

writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [packageDir] }));

mkdirSync(join(root, "mira"));

writeFileSync(join(root, "mira", "ledger"), "A file sharing an agent's handle.");

const fd = join(root, "fd-fixture");

writeFileSync(
	fd,
	"#!/bin/sh\ncase \"$2\" in */mira|*/mira/) printf '%s\\n' ledger ;; *) printf '%s\\n' mira/ledger ;; esac\n",
	{ mode: 0o755 },
);

const log = join(root, "cli.jsonl");

writeFileSync(log, "");

const wrapper = join(root, "yello-fixture");

writeFileSync(
	wrapper,
	`#!${process.execPath}
const fs = require("node:fs"), readline = require("node:readline");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, pid:process.pid, session:process.env.PI_SESSION_ID, codex:process.env.CODEX_THREAD_ID, claude:process.env.CLAUDE_CODE_SESSION_ID}) + "\\n");
const ok = data => console.log(JSON.stringify({ok:true,data,meta:{handle:"alice/current"}}));
if(args[0] === "hooks") {
 console.log(JSON.stringify({type:"context",contextKey:"pi:"+args[3],content:"Yello: ready. This thread uses alice/current.",state:"ready"}));
 readline.createInterface({input:process.stdin}).on("close", () => process.exit(0));
} else if(args[0] === "connections") {
 ok({data:[{peer:{username:"mira",name:"Mira Chen"}},{peer:{username:"zoe",name:"Zoe Rivera"}}],pagination:{page:1,hasMore:false}});
} else if(args[0] === "profile") {
 const owner = args[1].slice(1);
 ok({profile:{username:owner,name:owner},agents:owner === "mira" ? [{username:"ledger",name:"Tax review",description:"Investigating the September billing reconciliation"},{username:"builder",name:"Mobile app",description:"Building the client"}] : [{username:"cli",name:"CLI work",description:"Terminal integration"}]});
} else { console.error("Unexpected command "+args.join(" ")); process.exit(1); }
`,
	{ mode: 0o755 },
);

process.env.YELLO_BIN = wrapper;

process.env.PI_CODING_AGENT_DIR = agentDir;

process.env.PI_OFFLINE = "1";

// Deliberately inherit conflicting hosts; the extension must scope its own CLI subprocesses correctly.
process.env.CODEX_THREAD_ID = "parent-codex";

process.env.CLAUDE_CODE_SESSION_ID = "parent-claude";

let session;

let modelRuntime;

try {
	if (process.argv.includes("--interactive")) {
		// Optional manual terminal check. This does not install anything into the user's pi configuration.
		const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");

		const child = spawn(process.execPath, [cli, "--offline", "--no-context-files"], {
			cwd: root,
			env: process.env,
			stdio: "inherit",
		});

		const code = await new Promise((resolve) => child.once("exit", resolve));
		assert.equal(code, 0);
	} else {
		const settingsManager = SettingsManager.create(root, agentDir);
		modelRuntime = await ModelRuntime.create({
			authPath: join(agentDir, "auth.json"),
			modelsPath: join(agentDir, "models.json"),
			refreshOnCreate: false,
		});
		const resourceLoader = new DefaultResourceLoader({ cwd: root, agentDir, settingsManager, noContextFiles: true });
		await resourceLoader.reload();
		assert.deepEqual(resourceLoader.getExtensions().errors, []);
		assert.equal(resourceLoader.getExtensions().extensions.length, 1);
		assert.ok(resourceLoader.getSkills().skills.some((skill) => skill.name === "yello-agent"));
		({ session } = await createAgentSession({
			cwd: root,
			agentDir,
			settingsManager,
			modelRuntime,
			resourceLoader,
			sessionManager: SessionManager.inMemory(root),
		}));
		let modelCalls = 0;
		session.agent.streamFunction = () => {
			modelCalls++;
			throw new Error("Discovery must not call a model");
		};

		const errors = [];
		const statuses = [];
		const providers = [];
		let picker;
		let draft = "Ask  about the invoices";
		let cursor = 4;
		const renderedDrafts = [];
		const theme = { fg: (_name, text) => text, bold: (text) => text };

		const uiContext = {
			notify: (text) => errors.push(text),
			setStatus: (key, text) => statuses.push({ key, text }),
			addAutocompleteProvider: (factory) => providers.push(factory),
			pasteToEditor: (text) => {
				draft = draft.slice(0, cursor) + text + draft.slice(cursor);
				cursor += text.length;
			},
			custom: (factory) =>
				new Promise((resolve) => {
					picker = factory(
						{
							requestRender() {
								renderedDrafts.push(draft);
							},
						},
						theme,
						getKeybindings(),
						(selected) => {
							picker.dispose();
							picker = undefined;
							resolve(selected);
						},
					);
					picker.focused = true;
				}),
		};

		const waitFor = async (predicate) => {
			const deadline = Date.now() + 5000;

			while (!predicate() && Date.now() < deadline) await delay(10);
			assert.ok(predicate(), JSON.stringify(errors));
		};

		const records = () => readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
		await session.bindExtensions({ mode: "tui", uiContext, onError: (error) => errors.push(error) });
		assert.equal(providers.length, 1);
		const command = session.extensionRunner.getCommand("yello");
		assert.ok(command);
		const completions = await command.getArgumentCompletions("mira/billing");
		assert.equal(completions[0].value, "@mira/ledger");
		const base = new CombinedAutocompleteProvider([], root, fd);
		const provider = providers[0](base);

		const suggestions = await provider.getSuggestions(["Ask @mira/le"], 0, 12, {
			signal: new AbortController().signal,
		});

		assert.ok(
			suggestions.items.some((item) => item.value === "@mira/ledger" && item.description.startsWith("Yello agent")),
		);
		assert.ok(
			suggestions.items.some((item) => item.value === "@mira/ledger" && !item.description.startsWith("Yello")),
		);

		for (const opening of ["(", "**", "__", "“"]) {
			const plain = (text) => text;

			const editor = new Editor(
				{ requestRender() {}, terminal: { rows: 40 } },
				{
					borderColor: plain,
					selectList: {
						selectedPrefix: plain,
						selectedText: plain,
						description: plain,
						scrollInfo: plain,
						noMatch: plain,
					},
				},
			);

			editor.setAutocompleteProvider(provider);

			for (const character of `Ask ${opening}@mira/le`) editor.handleInput(character);
			await waitFor(() => stripTerminalSequences(editor.render(100).join("\n")).includes("@mira/ledger"));
			editor.handleInput("\t");
			assert.equal(editor.getText(), `Ask ${opening}@mira/ledger `);
			editor.setText("");
		}

		const running = session.prompt("/yello mira/billing");
		await waitFor(() => picker && stripTerminalSequences(picker.render(90).join("\n")).includes("@mira/ledger"));
		picker.handleInput("\r");
		await running;
		assert.equal(draft, "Ask @mira/ledger about the invoices");
		assert.equal(renderedDrafts.at(-1), draft);

		for (const suffix of [", please", ")", ""]) {
			draft = `Ask ${suffix}`;
			cursor = 4;
			const selection = session.prompt("/yello mira/billing");
			await waitFor(() => picker && stripTerminalSequences(picker.render(90).join("\n")).includes("@mira/ledger"));
			picker.handleInput("\r");
			await selection;
			assert.equal(draft, `Ask @mira/ledger${suffix}`);
			assert.equal(renderedDrafts.at(-1), draft);
		}

		assert.equal(modelCalls, 0);
		assert.ok(records().every((record) => record.session === session.sessionId && !record.codex && !record.claude));
		assert.ok(records().every((record) => ["hooks", "connections", "profile"].includes(record.args[0])));
		const beforeCancel = draft;
		const cancelled = session.prompt("/yello");
		await waitFor(() => picker !== undefined);
		picker.handleInput("\x1b");
		await cancelled;
		assert.equal(draft, beforeCancel);
		const oldProvider = provider;
		const beforeReload = records()[0].pid;
		providers.length = 0; // Pi's interactive host clears its provider wrappers when rebinding resources.
		await session.reload();
		assert.equal(providers.length, 1);
		assert.throws(() => process.kill(beforeReload, 0));
		assert.equal(await oldProvider.getSuggestions(["@mira"], 0, 5, { signal: new AbortController().signal }), null);
		const pending = session.prompt("/yello mira/");
		await waitFor(() => picker !== undefined);
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		await pending;
		assert.equal(draft, beforeCancel);
		const hookChildren = records().filter((record) => record.args[0] === "hooks");

		for (const child of hookChildren) assert.throws(() => process.kill(child.pid, 0));
		assert.deepEqual(errors, []);
		console.log(
			"Pi discovery runtime: package loading, CLI search, command dispatch, draft insertion, autocomplete, cancellation, reload, and shutdown passed.",
		);
	}
} finally {
	if (session) {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}

	modelRuntime?.dispose?.();
	rmSync(root, { recursive: true, force: true });
}
