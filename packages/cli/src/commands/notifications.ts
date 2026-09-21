import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { NotificationService } from "@/lib/notifications/service";

const setup = define({
	name: "setup",
	description: "Enable this user's native Yello notifications and send a setup notification",
	args: { pretty: prettyArg },
	run: async ({ values }) => {
		const result = await new NotificationService().setup();

		if (values.pretty)
			console.log("Yello notifications are enabled. OS notification and Focus settings control presentation.");
		else printSuccess("notifications.setup", result);
	},
});

const status = define({
	name: "status",
	description: "Inspect notification setup and available OS permission information without prompting",
	args: { pretty: prettyArg },
	run: async ({ values }) => {
		const result = await new NotificationService().status();

		if (values.pretty) {
			console.log(
				`Yello notifications: ${result.enabled ? "enabled" : "disabled"}; ${result.ready ? "ready to submit" : "not ready"}.`,
			);
			console.log(`Backend: ${result.backend}. OS authorization: ${result.authorization}.`);

			if (result.reason) console.log(result.reason);
		} else printSuccess("notifications.status", result);
	},
});

const disable = define({
	name: "disable",
	description: "Stop Yello from submitting notifications on this computer",
	args: { pretty: prettyArg },
	run: async ({ values }) => {
		const result = await new NotificationService().disable();

		if (values.pretty) console.log("Yello notifications are disabled.");
		else printSuccess("notifications.disable", result);
	},
});

const send = define({
	name: "send",
	description: "Submit a local native notification using the shared Yello identity",
	args: {
		title: { type: "string", required: true, description: "Notification title" },
		message: { type: "string", required: true, description: "Notification body" },
		id: { type: "string", description: "Optional notification identifier" },
		sound: { type: "boolean", description: "Request the default notification sound" },
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		const result = await new NotificationService().send(values);

		if (values.pretty) console.log("Notification submitted to the OS. Presentation depends on OS settings.");
		else printSuccess("notifications.send", result);
	},
});

export default defineGroup({
	name: "notifications",
	description: "Set up and send native notifications shared by all local Yello sessions",
	commands: [setup, status, disable, send],
});
