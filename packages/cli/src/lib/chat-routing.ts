import { SESSION_COMMAND_BUDGET_MS } from "./delivery/constants";
import { DeliveryDatabase } from "./delivery/database";
import { Journal } from "./delivery/journal";
import { CliError } from "./json-output";
import { getServerUrl } from "./runtime";
import { serverMismatch } from "./session-auth";
import { resolveSessionContext } from "./session-context";
import { recoverTransition } from "./transitions";

export function changeChatRoute(
	input: { chat: string; session?: string } & ({ kind: "claim" | "release" } | { kind: "route"; to: string }),
) {
	const { chat, session } = input;
	const context = resolveSessionContext(session);
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	const database = DeliveryDatabase.open({ mode: "write" });
	try {
		const journal = new Journal(database);
		const saved = journal.assignment(context.key, deadline);
		// Explicit contexts have no native route destination.
		if (!saved?.receiver_id) throw new CliError("Routing requires a native receiver.", "route_target_missing");

		const mismatch = serverMismatch(saved, getServerUrl());
		// Route writes cannot silently cross server origins.
		if (mismatch) throw new CliError(mismatch, "server_mismatch");

		const assignment = recoverTransition(journal, context.key, deadline);
		// Recovered intent must still select a native route destination.
		if (!assignment?.receiver_id) throw new CliError("Routing requires a native receiver.", "route_target_missing");

		const recoveredMismatch = serverMismatch(assignment, getServerUrl());
		// Identity recovery may have changed the selected origin.
		if (recoveredMismatch) throw new CliError(recoveredMismatch, "server_mismatch");

		switch (input.kind) {
			case "claim":
				return journal.claim(context.key, assignment.revision, chat, deadline);
			case "release":
				return journal.release(context.key, assignment.revision, chat, deadline);
			case "route": {
				const { to } = input;
				const destination = recoverTransition(journal, to, deadline);
				// Transfers require a selected native destination.
				if (!destination?.receiver_id) throw new CliError(`Context ${to} has no receiver.`, "route_target_missing");

				// Journal rechecks the destination's eligibility within the transfer transaction.
				return journal.route(
					{ contextKey: context.key, revision: assignment.revision, chatId: chat, to: destination.receiver_id },
					deadline,
				);
			}
		}
	} finally {
		database.close();
	}
}

export function defaultChats(session?: string) {
	const context = resolveSessionContext(session);
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	const database = DeliveryDatabase.open({ mode: "write" });
	try {
		const journal = new Journal(database);
		const saved = journal.assignment(context.key, deadline);
		// Explicit contexts have no native route destination.
		if (!saved?.receiver_id) throw new CliError("Routing requires a native receiver.", "route_target_missing");

		const mismatch = serverMismatch(saved, getServerUrl());
		// Route writes cannot silently cross server origins.
		if (mismatch) throw new CliError(mismatch, "server_mismatch");

		const assignment = recoverTransition(journal, context.key, deadline);
		// Recovered intent must still select a native route destination.
		if (!assignment?.receiver_id) throw new CliError("Routing requires a native receiver.", "route_target_missing");

		const recoveredMismatch = serverMismatch(assignment, getServerUrl());
		// Identity recovery may have changed the selected origin.
		if (recoveredMismatch) throw new CliError(recoveredMismatch, "server_mismatch");

		return journal.setDefault(context.key, assignment.revision, deadline);
	} finally {
		database.close();
	}
}

export function listRoutes(session?: string) {
	const context = resolveSessionContext(session);
	const deadline = performance.now() + SESSION_COMMAND_BUDGET_MS;
	const database = DeliveryDatabase.open({ mode: "read" });
	try {
		const journal = new Journal(database);
		const assignment = journal.assignment(context.key, deadline);
		// Standalone contexts have no native routes to inspect.
		if (!assignment?.receiver_id) throw new CliError("Routing requires a native receiver.", "route_target_missing");

		// Diagnostics use stderr because §14 fixes the routes data to default and routes only.
		const warning = serverMismatch(assignment, getServerUrl());
		if (warning) process.stderr.write(`Warning: ${warning}\n`);

		// Read-only callers expose persisted intent without finalizing it.
		if (assignment.state === "transitioning")
			process.stderr.write(
				`pending: identity_switch_pending transitionId=${assignment.transition.id} ageMs=${Math.max(0, Date.now() - assignment.transition.startedAt)}\n`,
			);
		const result = journal.routes(assignment.server_url, assignment.identity_id, deadline);
		return {
			default: result.default,
			routes: result.routes.map(({ chat_id, receiver_id, context_key }) => ({
				chatId: chat_id,
				receiverId: receiver_id,
				context: context_key,
			})),
		};
	} finally {
		database.close();
	}
}
