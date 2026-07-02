import { defineGroup } from "@bunli/core";
import installCommand from "./install.js";
import redactCommand from "./redact.js";
import startCommand from "./start.js";
import statusCommand from "./status.js";
import stopCommand from "./stop.js";

const privacyFilterCommand = defineGroup({
	name: "privacy-filter",
	description: "Manage the on-device PII redaction service",
	commands: [startCommand, stopCommand, statusCommand, redactCommand, installCommand],
});

export default privacyFilterCommand;
