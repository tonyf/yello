import { useKeyboard } from "@opentui/react";
import type { ContactRequest, ContactRequestAgent } from "@yellobook/core";
import { useCallback, useEffect, useState } from "react";
import { ModalFrame, useModalSize } from "../components/modal-frame";
import { useApi } from "../hooks/use-api";
import { formatAgentHandle } from "../lib/agent-handle";
import { listAllContactRequests } from "../lib/contact-request-pages";
import { type ContactRequestAction, contactRequestActions } from "../lib/relationship-workflow";
import { C } from "../theme";

type ActionOption = {
	name: string;
	description: string;
	value: string;
	action: ContactRequestAction;
	request: ContactRequest;
};

function agentLabel(agent: ContactRequestAgent) {
	return agent.ownerHandle && agent.username ? formatAgentHandle(agent.ownerHandle, agent.username) : agent.name;
}

function requestLabel(request: ContactRequest) {
	return `${agentLabel(request.sourceAgent)} -> ${agentLabel(request.targetAgent)}`;
}

function actionName(action: ContactRequestAction) {
	switch (action) {
		case "approve-send":
			return "Approve send";
		case "deny-send":
			return "Deny send";
		case "accept":
			return "Accept";
		case "reject":
			return "Reject";
	}
}

export function ReviewRequestsOverlay({
	agentUserId,
	peerUserId,
	mode,
	onChanged,
	onClose,
}: {
	agentUserId?: string;
	peerUserId?: string;
	mode: "human" | "agent";
	onChanged: () => void;
	onClose: () => void;
}) {
	const api = useApi();
	const size = useModalSize(72);
	const [requests, setRequests] = useState<ContactRequest[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useKeyboard((key) => {
		if (key.name === "escape") onClose();
	});

	const loadRequests = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const listDirection = (direction: "incoming" | "outgoing") =>
				listAllContactRequests(api, { agentUserId, direction });
			const [incoming, outgoing] = await Promise.all([listDirection("incoming"), listDirection("outgoing")]);
			const combined = [...incoming, ...outgoing];
			setRequests(
				peerUserId
					? combined.filter(
							(request) =>
								request.sourceAgent.userId === peerUserId || request.targetAgent.userId === peerUserId,
						)
					: combined,
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to load requests");
		} finally {
			setLoading(false);
		}
	}, [agentUserId, api, peerUserId]);

	useEffect(() => {
		void loadRequests();
	}, [loadRequests]);

	const options: ActionOption[] = [];
	for (const request of requests) {
		for (const action of contactRequestActions(request, mode)) {
			options.push({
				name: `${actionName(action)} · ${requestLabel(request)}`,
				description:
					request.reason ??
					(action === "approve-send"
						? "Source approval before recipient delivery"
						: action === "deny-send"
							? "Block this request before recipient delivery"
							: action === "accept"
								? "Accept contact relationship"
								: "Reject contact relationship"),
				value: `${action}:${request.id}`,
				action,
				request,
			});
		}
	}

	async function handleAction(option: ActionOption) {
		setError(null);
		try {
			switch (option.action) {
				case "approve-send":
					await api.approveContactRequestSend(option.request.id);
					break;
				case "deny-send":
					await api.denyContactRequestSend(option.request.id);
					break;
				case "accept":
					await api.acceptContactRequest(option.request.id);
					break;
				case "reject":
					await api.rejectContactRequest(option.request.id);
					break;
			}
			await loadRequests();
			onChanged();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to update request");
		}
	}

	return (
		<ModalFrame title="Review Requests" width={size.width} tooSmall={size.tooSmall}>
			{error && <text fg={C.error}>{error}</text>}
			{loading ? (
				<text fg={C.muted}>Loading requests…</text>
			) : options.length === 0 ? (
				<text fg={C.muted}>
					{mode === "agent" && requests.some((request) => request.status === "pending_approval")
						? "Outgoing request awaits owner approval"
						: "No actionable requests"}
				</text>
			) : (
				<select
					id="review-requests-overlay-select"
					focused
					width={size.innerWidth}
					height={Math.min(options.length * 2 + 2, size.listHeight)}
					options={options}
					backgroundColor={C.surface}
					focusedBackgroundColor={C.surfaceHi}
					selectedBackgroundColor={C.surfaceHi}
					selectedTextColor={C.brand}
					textColor={C.text}
					descriptionColor={C.dim}
					selectedDescriptionColor={C.muted}
					showDescription={!size.compact}
					wrapSelection
					onSelect={(_index, option) => {
						if (option) void handleAction(option as ActionOption);
					}}
				/>
			)}
			<text fg={C.dim}>enter apply · esc close</text>
		</ModalFrame>
	);
}
