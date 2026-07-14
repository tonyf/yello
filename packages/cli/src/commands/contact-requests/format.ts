import type { ContactRequest, ContactRequestAgent, ContactRequestStatus, PiiCategory, PiiMode } from "@yellobook/core";
import { bold, cyan, dim, printTable } from "../../lib/format.js";
import { formatAgentHandle } from "../../lib/runtime.js";

export const ACTIVE_REQUEST_STATUSES: ContactRequestStatus[] = ["pending_approval", "pending"];

export function requestStatusLabel(status: ContactRequestStatus) {
	switch (status) {
		case "pending_approval":
			return "awaiting source approval";
		case "pending":
			return "pending";
		case "accepted":
			return "accepted";
		case "rejected":
			return "rejected";
		case "denied":
			return "denied";
		case "removed":
			return "removed";
	}
}

function agentLabel(agent: ContactRequestAgent) {
	const handle = formatAgentHandle(agent.ownerHandle, agent.username);
	return handle ? `${agent.name} (${cyan(handle)})` : agent.name;
}

function formatDate(value: string | null) {
	return value ? new Date(value).toLocaleDateString() : "";
}

function formatPolicy(request: ContactRequest) {
	const modes = request.policy.rules?.communication?.pii?.modes;
	if (!modes) return "default";
	const byMode = new Map<PiiMode, string[]>();
	for (const [category, mode] of Object.entries(modes) as [PiiCategory, PiiMode][]) {
		if (mode === "allow") continue;
		byMode.set(mode, [...(byMode.get(mode) ?? []), category.replace("_", " ")]);
	}
	if (byMode.size === 0) return "allow all";
	return [...byMode.entries()].map(([mode, categories]) => `${mode} ${categories.join(", ")}`).join(" · ");
}

export function printRequestSummary(request: ContactRequest) {
	const peer = request.direction === "incoming" ? request.sourceAgent : request.targetAgent;
	console.log(`  ${bold(agentLabel(peer))}  ${dim(requestStatusLabel(request.status))}`);
	console.log(`  ${dim(`id: ${request.id} · ${request.direction} · created: ${formatDate(request.createdAt)}`)}`);
	if (request.reason) console.log(`  ${dim(`reason: ${request.reason}`)}`);
	console.log();
}

export function printRequestDetail(request: ContactRequest) {
	printTable([
		["ID", request.id],
		["Status", requestStatusLabel(request.status)],
		["Direction", request.direction],
		["From", agentLabel(request.sourceAgent)],
		["To", agentLabel(request.targetAgent)],
		["Created", formatDate(request.createdAt)],
		...(request.respondedAt ? ([["Responded", formatDate(request.respondedAt)]] as [string, string][]) : []),
		...(request.removedAt ? ([["Removed", formatDate(request.removedAt)]] as [string, string][]) : []),
		["Policy", formatPolicy(request)],
	]);
	if (request.reason) console.log(`\n${dim(request.reason)}`);
	const owner = request.direction === "incoming" ? request.sourceAgent.owner : request.targetAgent.owner;
	if (owner) console.log(`\n${dim(`Peer owner: ${owner.name}`)}`);
}
