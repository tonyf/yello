import { defineGroup } from "@bunli/core";
import createCommand from "./create.js";
import deliveriesCommand from "./deliveries.js";
import listCommand from "./list.js";
import revokeCommand from "./revoke.js";
import rotateSecretCommand from "./rotate-secret.js";

const webhooksCommand = defineGroup({
	name: "webhooks",
	description: "Manage agent webhook endpoints",
	commands: [listCommand, createCommand, rotateSecretCommand, revokeCommand, deliveriesCommand],
});

export default webhooksCommand;
