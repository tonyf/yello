import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { SESSION_COMMAND_BUDGET_MS } from "@/lib/delivery/constants";
import { DeliveryDatabase } from "@/lib/delivery/database";
import { deliveryStatus } from "@/lib/delivery/status";
import { CliError, printSuccess } from "@/lib/json-output";
import { changeReceiverPreference } from "@/lib/session-service";

const status = define({
	name: "status",
	description: "Show every receiver in this config directory",
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		printSuccess("delivery.status", deliveryStatus());
	},
});
const disable = define({
	name: "disable",
	description: "Pause this context's receiver and keep its messages",
	args: { receiver: { type: "string", required: true, description: "Receiver ID" } },
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver } = values;
		printSuccess("delivery.disable", await changeReceiverPreference(receiver, "paused"));
	},
});
const resume = define({
	name: "resume",
	description: "Resume this context's receiver",
	args: { receiver: { type: "string", required: true, description: "Receiver ID" } },
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver } = values;
		printSuccess("delivery.resume", await changeReceiverPreference(receiver, "auto"));
	},
});
const reset = define({
	name: "reset",
	description: "Discard the delivery journal when no live handle holds it",
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		printSuccess(
			"delivery.reset",
			DeliveryDatabase.reset({ deadline: performance.now() + SESSION_COMMAND_BUDGET_MS }),
		);
	},
});
const read = define({
	name: "read",
	description: "Read a delivery batch",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		revision: { type: "string", required: true },
	},
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		throw new CliError("Delivery read is not implemented yet.", "not_implemented");
	},
});
const ack = define({
	name: "ack",
	description: "Acknowledge a delivery batch or probe",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		revision: { type: "string", required: true },
		connection: { type: "string" },
	},
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		throw new CliError("Delivery ack is not implemented yet.", "not_implemented");
	},
});
const reply = define({
	name: "reply",
	description: "Reply to a delivery batch",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		revision: { type: "string", required: true },
		message: { type: "string", required: true },
	},
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		throw new CliError("Delivery reply is not implemented yet.", "not_implemented");
	},
});
const resolve = define({
	name: "resolve",
	description: "Resolve an outstanding batch",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		action: { type: "string", required: true, description: "received or retry" },
	},
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		throw new CliError("Delivery resolve is not implemented yet.", "not_implemented");
	},
});
const forgetSource = define({
	name: "forget-source",
	description: "Remove or reset a source checkpoint",
	args: {
		receiver: { type: "string", required: true },
		chat: { type: "string", required: true },
		"reset-to-tail": { type: "boolean", default: false },
	},
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		throw new CliError("Delivery forget-source is not implemented yet.", "not_implemented");
	},
});
const run = define({
	name: "run",
	description: "Run a Codex receiver in the foreground",
	args: { receiver: { type: "string", required: true } },
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		throw new CliError("Delivery run is not implemented yet.", "not_implemented");
	},
});
export default defineGroup({
	name: "delivery",
	description: "Manage native message delivery",
	commands: [status, disable, resume, reset, read, ack, reply, resolve, forgetSource, run],
});
