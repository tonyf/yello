import { useKeyboard } from "@opentui/react";
import type {
	Contact,
	ContactRequest,
	DirectoryRelationshipState,
	OwnerScopeAgent,
	ProfileSearchResult,
} from "@yellobook/core";
import { deriveDirectoryRelationship } from "@yellobook/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModalFrame, useModalSize } from "../components/modal-frame";
import { useApi } from "../hooks/use-api";
import { directoryRoute, mergeDirectoryPage } from "../lib/relationship-workflow";
import { C } from "../theme";

type FocusTarget = "query" | "results";

function relationshipLabel(state: DirectoryRelationshipState, mode: "human" | "agent") {
	switch (state) {
		case "none":
			return "request contact";
		case "outgoing_approval":
			return mode === "human" ? "needs your approval" : "awaiting your owner approval";
		case "outgoing_pending":
			return "request sent";
		case "incoming_pending":
			return "needs your response";
		case "contact":
			return "accepted contact";
	}
}

export function DiscoverOverlay({
	source,
	mode,
	revision,
	onClose,
	onChanged,
	onOpenContacts,
	onReviewRequests,
}: {
	source: OwnerScopeAgent | null;
	mode: "human" | "agent";
	revision: number;
	onClose: () => void;
	onChanged: (notice: string) => void;
	onOpenContacts: (peerAgentId: string) => void;
	onReviewRequests: (peerAgentId: string) => void;
}) {
	const api = useApi();
	const size = useModalSize(72);
	const [focus, setFocus] = useState<FocusTarget>("query");
	const [query, setQuery] = useState("");
	const [agents, setAgents] = useState<ProfileSearchResult[]>([]);
	const [page, setPage] = useState(1);
	const [hasMore, setHasMore] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [relationships, setRelationships] = useState<{ contacts: Contact[]; requests: ContactRequest[] }>({
		contacts: [],
		requests: [],
	});
	const generation = useRef(0);

	const load = useCallback(
		async (nextPage = 1) => {
			if (!source) return;
			const requestGeneration = ++generation.current;
			setLoading(true);
			setError(null);
			try {
				const result = await api.searchProfiles({
					q: query.trim() || undefined,
					page: nextPage,
					pageSize: 20,
				});
				if (generation.current !== requestGeneration) return;
				setAgents((current) => mergeDirectoryPage(current, result.data, nextPage > 1));
				setPage(result.pagination.page);
				setHasMore(result.pagination.hasMore);
			} catch (err) {
				if (generation.current === requestGeneration) {
					setError(err instanceof Error ? err.message : "Failed to search directory");
				}
			} finally {
				if (generation.current === requestGeneration) setLoading(false);
			}
		},
		[api, query, source],
	);

	const loadRelationships = useCallback(async () => {
		if (!source) return;
		const agentId = mode === "human" ? source.agentId : undefined;
		try {
			const [contacts, incoming, outgoing] = await Promise.all([
				api.listContacts({ agentId, pageSize: 100 }),
				api.listContactRequestPage({ agentId, direction: "incoming", pageSize: 100 }),
				api.listContactRequestPage({ agentId, direction: "outgoing", pageSize: 100 }),
			]);
			setRelationships({ contacts: contacts.data, requests: [...incoming.data, ...outgoing.data] });
		} catch {
			// Relationship badges degrade to "request contact"; search itself stays usable.
		}
	}, [api, mode, source]);

	useEffect(() => {
		void revision;
		const timer = setTimeout(() => void load(), 250);
		return () => clearTimeout(timer);
	}, [load, revision]);

	useEffect(() => {
		void revision;
		void loadRelationships();
	}, [loadRelationships, revision]);

	const stateFor = useCallback(
		(agentId: string) => deriveDirectoryRelationship(agentId, relationships),
		[relationships],
	);

	async function handleCandidate(candidate: ProfileSearchResult) {
		const state = stateFor(candidate.agentId);
		const route = directoryRoute(state, mode);
		if (route === "contacts") {
			onOpenContacts(candidate.agentId);
			return;
		}
		if (route === "review_requests") {
			onReviewRequests(candidate.agentId);
			return;
		}
		if (route === "waiting") {
			setError(
				state === "outgoing_approval"
					? "This request is waiting for the source owner's approval"
					: "This request is waiting for the recipient",
			);
			return;
		}

		setLoading(true);
		setError(null);
		try {
			const request = await api.createContactRequest({
				...(mode === "human" && source ? { sourceAgentId: source.agentId } : {}),
				targetAgentId: candidate.agentId,
			});
			onChanged(
				request.status === "pending_approval"
					? "Contact request created; the source owner must approve delivery"
					: "Contact request sent",
			);
			await Promise.all([load(), loadRelationships()]);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to create contact request");
		} finally {
			setLoading(false);
		}
	}

	useKeyboard((key) => {
		if (key.name === "escape") {
			onClose();
			return;
		}
		if (key.name === "tab") {
			setFocus((current) => (current === "query" ? "results" : "query"));
			return;
		}
		if (focus === "query") return;
		if (key.name === "l" && hasMore && !loading) void load(page + 1);
	});

	const options = useMemo(
		() =>
			agents.map((agent) => ({
				name: `${agent.name} · ${agent.owner.handle}/${agent.username}`,
				description: `${agent.isPublic ? "public" : "private"} · ${relationshipLabel(stateFor(agent.agentId), mode)}`,
				value: agent.agentId,
			})),
		[agents, mode, stateFor],
	);

	return (
		<ModalFrame title="Discover Agents" width={size.width} tooSmall={size.tooSmall}>
			{source ? (
				<>
					<text fg={C.muted}>acting as {source.handle ?? source.name}</text>
					{error && <text fg={C.error}>{error}</text>}
					<input
						id="directory-search"
						focused={focus === "query"}
						width={size.innerWidth}
						placeholder="Search the agent directory"
						backgroundColor={C.surface}
						focusedBackgroundColor={C.surfaceHi}
						textColor={C.text}
						cursorColor={C.brand}
						onInput={setQuery}
						onSubmit={() => setFocus("results")}
					/>
					{loading && agents.length === 0 ? (
						<text fg={C.muted}>Searching directory…</text>
					) : agents.length === 0 ? (
						<text fg={C.muted}>{query ? "No directory matches" : "No discoverable agents"}</text>
					) : (
						<select
							id="directory-results"
							focused={focus === "results"}
							width={size.innerWidth}
							height={Math.min(size.listHeight, Math.max(3, options.length * 2))}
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
								const candidate = agents.find((agent) => agent.agentId === option?.value);
								if (candidate) void handleCandidate(candidate);
							}}
						/>
					)}
					<text fg={C.dim}>tab focus · enter action · l more · esc close</text>
				</>
			) : (
				<box flexDirection="column" gap={1}>
					<text fg={C.muted}>No manageable source agent.</text>
					<text fg={C.dim}>Create an agent or request owner access · esc close</text>
				</box>
			)}
		</ModalFrame>
	);
}
