import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { CliError } from "../json-output";
import { getServerUrl } from "../runtime";
import { serverMismatch } from "../session-auth";
import { resolveSessionContext } from "../session-context";
import type { Harness } from "../session-types";
import { MAX_OFFERS, REOFFER_MS, SESSION_COMMAND_BUDGET_MS, STREAM_FRESH_MS } from "./constants";
import { configDirectory, DeliveryDatabase } from "./database";
import { Journal } from "./journal";
import { processOutcome } from "./process-identity";
import { HookConfiguration, HookLocations } from "./schemas";
import { cliInvocation, shellQuote } from "./setup";
import type { ReceiverStatus, ReceiverView } from "./types";

export type StatusInput = ReturnType<Journal["statusInputs"]>[number];
export type StatusEvidence = StatusInput & {
	hooks: ReceiverView["hooks"];
	bindingCurrent: boolean;
	now: number;
};

export function hooksStatus(harness: Harness): ReceiverView["hooks"] {
	let configPath =
		harness === "codex"
			? join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "hooks.json")
			: join(homedir(), ".claude", "settings.json");
	try {
		const locations = HookLocations.parse(
			JSON.parse(readFileSync(join(configDirectory(), "delivery", "hooks.json"), "utf8")),
		);
		configPath = locations[harness]?.configPath ?? configPath;
	} catch {
		/* A missing registration leaves the harness's default location in effect. */
	}
	try {
		const config = HookConfiguration.parse(JSON.parse(readFileSync(configPath, "utf8")));
		const command = `exec ${[...cliInvocation(), "hook", "run", "--harness", harness].map(shellQuote).join(" ")} # yello-native:${harness}`;
		const events =
			harness === "codex"
				? ["SessionStart", "SubagentStart", "SubagentStop", "UserPromptSubmit", "Stop"]
				: ["SessionStart", "SubagentStart", "UserPromptSubmit", "Stop"];
		const installed = events.every((event) =>
			config.hooks?.[event]?.some((group) =>
				group.hooks.some((handler) => handler.type === "command" && handler.command === command),
			),
		);
		return { installed, configPath };
	} catch {
		return { installed: false, configPath };
	}
}

/** First match wins. All process and configuration observations are captured by the caller. */
export function deriveState(input: StatusEvidence): ReceiverStatus {
	const { receiver: r, assignment: a, head, now } = input;
	const lastFailure = r.failure && r.failure.endpointEpoch !== r.endpoint_epoch && { lastFailure: r.failure };
	// Historical receivers cannot inherit the selected receiver's policy.
	if (a?.receiver_id !== r.id) return { state: "offline", ...(r.failure && { lastFailure: r.failure }) };

	// Pending transitions take precedence over both policy and delivery diagnostics.
	if (a.state === "transitioning")
		return {
			state: "pending",
			code: "identity_switch_pending",
			pending: { transitionId: a.transition.id, ageMs: Math.max(0, now - a.transition.startedAt) },
			...lastFailure,
		};

	// Paused and manual assignments do not advertise a delivery path.
	if (a.preference !== "auto") return { state: "offline", ...lastFailure };

	const failure = r.failure?.endpointEpoch === r.endpoint_epoch ? r.failure : null;
	const expired = head?.phase === "offered" && now - head.offer.at >= REOFFER_MS;
	const overdue = expired && head.offers >= MAX_OFFERS;
	// Current failures and exhausted presentation budgets require intervention.
	if (!r.enabled || failure || overdue)
		return {
			state: "needs_attention",
			code: failure?.code ?? (overdue ? "receipt_overdue" : undefined),
			message: failure?.message,
			...lastFailure,
		};

	// A live reservation remains visible even when push is ready.
	if (head?.phase === "offered")
		return { state: "awaiting_receipt", ...(expired && { reofferDue: true }), ...lastFailure };
	return { ...pushState(input), ...lastFailure };
}

function pushState(input: StatusEvidence): ReceiverStatus {
	const { receiver: r, assignment: a, connection: c, lock, hooks, bindingCurrent, now } = input;
	// Readiness requires a current probe receipt, a live owner and fresh ingestion.
	if (
		r.baseline_at !== null &&
		c?.active === 1 &&
		c.verified_at !== null &&
		c.endpoint_epoch === r.endpoint_epoch &&
		c.assignment_revision === a?.revision &&
		bindingCurrent &&
		lock?.alive === "alive" &&
		lock.receiver_id === r.id &&
		lock.owner === c.owner &&
		r.scan_at !== null &&
		now - r.scan_at <= STREAM_FRESH_MS
	)
		return { state: "ready" };

	// Only native owners can report a connecting push path.
	if (lock?.receiver_id === r.id && lock.alive !== "dead" && lock.role !== "hook" && lock.role !== "maintenance") {
		const code = r.push_unsupported
			? "codex_push_unsupported"
			: r.endpoint.harness === "claude" && !bindingCurrent
				? "channel_unbound"
				: "push_unverified";
		return { state: "connecting", code };
	}

	// Installed hooks remain a delivery path without an eligible push owner.
	if (hooks.installed)
		return {
			state: "turn_boundary",
			message:
				r.endpoint.harness === "codex"
					? "Hooks are installed. Codex trust in /hooks cannot be observed."
					: "Hooks are installed.",
		};
	return { state: "needs_setup" };
}

export function receiverView(
	input: StatusInput,
	hooks: ReceiverView["hooks"] = hooksStatus(input.receiver.endpoint.harness),
	now = Date.now(),
): ReceiverView {
	const { receiver: r, assignment: a, head, depth, lock, connection: c, bindings } = input;
	const selected = a?.receiver_id === r.id;
	const bindingCurrent =
		r.endpoint.harness !== "claude" ||
		bindings.some(
			(binding) =>
				binding.context_key === r.context_key &&
				binding.binding_revision === c?.binding_revision &&
				processOutcome(binding.pid, binding.process_start) === "alive",
		);
	return {
		id: r.id,
		context: r.context_key,
		serverUrl: r.server_url,
		handle: r.handle,
		identityId: r.identity_id,
		enabled: Boolean(r.enabled),
		selected,
		preference: selected ? a.preference : null,
		depth,
		...(head
			? {
					head: {
						batchId: head.id,
						phase: head.phase,
						offers: head.offers,
						...(head.phase === "offered" ? { offeredAt: head.offer.at } : {}),
					},
				}
			: {}),
		...(lock ? { lock: { role: lock.role, pid: lock.pid, alive: lock.alive } } : {}),
		...(c
			? {
					connection: {
						path: c.path,
						generation: c.generation,
						verified: Boolean(
							selected &&
								a?.state === "active" &&
								lock?.receiver_id === r.id &&
								c.active &&
								c.verified_at !== null &&
								c.endpoint_epoch === r.endpoint_epoch &&
								c.assignment_revision === a?.revision &&
								bindingCurrent &&
								lock?.alive === "alive" &&
								lock.owner === c.owner,
						),
					},
				}
			: {}),
		hooks,
		...deriveState({ ...input, hooks, bindingCurrent, now }),
	};
}

export function deliveryStatus() {
	const database = DeliveryDatabase.open({ mode: "read" });
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	try {
		const journal = new Journal(database);
		let contextKey: string | undefined;
		try {
			contextKey = resolveSessionContext().key;
		} catch (error) {
			if (!(error instanceof CliError) || error.code !== "session_context_required") throw error;
		}
		const inputs = journal.statusInputs(deadline);
		const assignment =
			inputs.find(({ assignment }) => assignment?.context_key === contextKey)?.assignment ??
			(contextKey ? journal.assignment(contextKey, deadline) : null);
		const warning = assignment ? serverMismatch(assignment, getServerUrl()) : null;
		const hooks = new Map<Harness, ReceiverView["hooks"]>();
		const now = Date.now();
		const receivers = inputs.map((input) => {
			const { harness } = input.receiver.endpoint;
			let evidence = hooks.get(harness);
			if (!evidence) {
				evidence = hooksStatus(harness);
				hooks.set(harness, evidence);
			}
			return receiverView(input, evidence, now);
		});
		// The §14 output has no warning field. Keep mismatch diagnostic on the selected receiver.
		if (warning) {
			const selected = receivers.find((receiver) => receiver.id === assignment?.receiver_id);
			if (selected) selected.message = [selected.message, `Warning: ${warning}`].filter(Boolean).join(" ");
			else process.stderr.write(`Warning: ${warning}\n`);
		}
		return { receivers };
	} finally {
		database.close();
	}
}
