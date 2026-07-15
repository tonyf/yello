import { type ChildProcess, spawn } from "node:child_process";
import { useKeyboard } from "@opentui/react";
import {
	type Chat,
	type ChatDetail,
	getPrivacyFilterStatus,
	type OwnerScopeAgent,
	startPrivacyFilterDaemon,
	stopPrivacyFilterDaemon,
} from "@yellobook/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BottomBar, TopBar } from "../components/layout";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { getStoredAgentKey } from "../lib/agent-keys";
import { chatInteractionAccess } from "../lib/chat-participant";
import { privacyFilterHealthy } from "../lib/privacy-filter";
import { type ChatPeer, resolveActingSource } from "../lib/relationship-workflow";
import {
	formatRuntimeStatus,
	isRuntimeActive,
	type RuntimeStatusState,
	transitionRuntimeStatus,
} from "../lib/runtime-status";
import {
	computeUnread,
	hydrateReadCursorsForViewer,
	nextUnreadChatId,
	readCursorForViewer,
	type UnreadState,
} from "../lib/unread";
import { BecomeAgentOverlay } from "../overlays/become-agent";
import { CommandPalette } from "../overlays/command-palette";
import { ContactsOverlay } from "../overlays/contacts";
import { CreateAgentOverlay } from "../overlays/create-agent";
import { DiscoverOverlay } from "../overlays/discover";
import { NewChatOverlay } from "../overlays/new-chat";
import { ReviewRequestsOverlay } from "../overlays/review-requests";
import { AgentsPane } from "../panes/agents-pane";
import { ChatsPane } from "../panes/chats-pane";
import { MessagesPane } from "../panes/messages-pane";
import type { FocusedPane, Overlay } from "../types";

const PANE_ORDER: FocusedPane[] = ["agents", "chats", "messages"];

type RuntimeState = RuntimeStatusState & {
	process: ChildProcess | null;
};

export function MessengerScreen({ onSignOut }: { onSignOut: () => void }) {
	const api = useApi();
	const auth = useAuth();
	const isAgentMode = !!auth.actingAsAgent;

	const [agents, setAgents] = useState<OwnerScopeAgent[]>([]);
	// Team runtime controls are an owner-management surface. Agent mode only exposes
	// the authenticated identity, so it must not act on the hidden owner inventory.
	const teamRuntimeAgents = isAgentMode ? [] : agents;
	const [chats, setChats] = useState<Chat[]>([]);
	const [selectedAgent, setSelectedAgent] = useState<OwnerScopeAgent | null>(null);
	const actingSource = resolveActingSource({ actingAsAgent: auth.actingAsAgent, selectedAgent });
	const myUserId = actingSource?.userId ?? "";
	const [selectedChat, setSelectedChat] = useState<Chat | null>(null);
	const [selectedChatDetail, setSelectedChatDetail] = useState<ChatDetail | null>(null);
	const selectedWriteEligibility =
		selectedChatDetail && selectedChatDetail.id === selectedChat?.id ? selectedChatDetail.writeEligibility : null;
	const chatAccess = chatInteractionAccess({
		isAgentMode,
		participantUserId: actingSource?.userId ?? null,
		writeEligibility: selectedWriteEligibility,
	});
	const [focusedPane, setFocusedPane] = useState<FocusedPane>("agents");
	const [overlay, setOverlay] = useState<Overlay>(null);
	const [runtimeStates, setRuntimeStates] = useState<Record<string, RuntimeState>>({});
	const [latestSeqNums, setLatestSeqNums] = useState<Record<string, number>>({});
	const [localReadCursors, setLocalReadCursors] = useState<Record<string, number>>({});
	const [unreadViewerId, setUnreadViewerId] = useState(myUserId);
	const [privacyFilterOn, setPrivacyFilterOn] = useState(false);
	const [privacyFilterProcessRunning, setPrivacyFilterProcessRunning] = useState(false);
	const [privacyFilterNotice, setPrivacyFilterNotice] = useState<string | null>(null);
	const [relationshipRevision, setRelationshipRevision] = useState(0);
	const [workflowNotice, setWorkflowNotice] = useState<string | null>(null);
	const [workflowError, setWorkflowError] = useState<string | null>(null);
	const dataGenerationRef = useRef(0);
	const chatDetailGenerationRef = useRef(0);

	useEffect(
		() => () => {
			dataGenerationRef.current += 1;
			chatDetailGenerationRef.current += 1;
		},
		[],
	);

	// The privacy filter daemon is shared and externally managed (yello privacy-filter
	// start/stop can race this TUI), so its state is polled, not tracked.
	useEffect(() => {
		let cancelled = false;
		const refresh = () => {
			getPrivacyFilterStatus()
				.then((status) => {
					if (cancelled) return;
					setPrivacyFilterOn(status.healthy);
					setPrivacyFilterProcessRunning(status.pidAlive && status.pidMatchesState);
				})
				.catch(() => {});
		};
		refresh();
		const interval = setInterval(refresh, 15_000);
		return () => {
			cancelled = true;
			clearInterval(interval);
		};
	}, []);

	// Read cursors are per viewer; drop locally derived state when the acting identity changes.
	useEffect(() => {
		if (unreadViewerId === myUserId) return;
		setUnreadViewerId(myUserId);
		setLatestSeqNums({});
		setLocalReadCursors({});
	}, [myUserId, unreadViewerId]);

	const runtimeStatuses = useMemo(
		() =>
			Object.fromEntries(
				Object.entries(runtimeStates).map(([agentId, state]) => [agentId, formatRuntimeStatus(state)]),
			),
		[runtimeStates],
	);
	const selectedRuntimeState = selectedAgent ? runtimeStates[selectedAgent.userId] : null;
	const selectedRuntimeStatus = selectedRuntimeState?.status ?? null;
	const hasRunningRuntimes = useMemo(
		() => Object.values(runtimeStates).some((state) => isRuntimeActive(state)),
		[runtimeStates],
	);

	const unreadByChatId = useMemo(() => {
		const result: Record<string, UnreadState> = {};
		for (const chat of chats) {
			const serverCursor = readCursorForViewer(chat, myUserId, auth.session?.user.id ?? null);
			const cursor = Math.max(serverCursor ?? -1, localReadCursors[chat.id] ?? -1);
			result[chat.id] = computeUnread(latestSeqNums[chat.id], cursor >= 0 ? cursor : null);
		}
		return result;
	}, [auth.session?.user.id, chats, latestSeqNums, localReadCursors, myUserId]);

	const handleChatRead = useCallback((chatId: string, seqNum: number) => {
		setLatestSeqNums((current) => ((current[chatId] ?? -1) >= seqNum ? current : { ...current, [chatId]: seqNum }));
		setLocalReadCursors((current) =>
			(current[chatId] ?? -1) >= seqNum ? current : { ...current, [chatId]: seqNum },
		);
	}, []);

	const refreshSelectedChatDetail = useCallback(
		(chatId: string) => {
			const generation = ++chatDetailGenerationRef.current;
			setSelectedChatDetail(null);
			api.getChatDetail(chatId)
				.then((detail) => {
					if (chatDetailGenerationRef.current !== generation) return;
					setSelectedChat((current) => (current?.id === chatId ? detail : current));
					setSelectedChatDetail(detail);
				})
				.catch((error: unknown) => {
					if (chatDetailGenerationRef.current !== generation) return;
					setWorkflowError(error instanceof Error ? error.message : "Failed to refresh chat access");
				});
		},
		[api],
	);

	const refreshData = useCallback(() => {
		const generation = ++dataGenerationRef.current;
		const isCurrent = () => dataGenerationRef.current === generation;
		setWorkflowError(null);
		if (isAgentMode && auth.actingAsAgent) {
			api.listChats()
				.then((result) => {
					if (isCurrent()) setChats(result);
				})
				.catch((error: unknown) => {
					if (!isCurrent()) return;
					setWorkflowError(error instanceof Error ? error.message : "Failed to load chats");
				});
			api.listOwnerScopeAgents()
				.then((result) => {
					if (isCurrent()) setAgents(result);
				})
				.catch((error: unknown) => {
					if (!isCurrent()) return;
					setWorkflowError(error instanceof Error ? error.message : "Failed to load owner agents");
				});
		} else {
			void (async () => {
				try {
					const result = await api.listOwnerScopeAgents();
					if (!isCurrent()) return;
					const manageable = result.filter((agent) => agent.canManage);
					setAgents(manageable);
					const source =
						selectedAgent && manageable.some((agent) => agent.userId === selectedAgent.userId)
							? selectedAgent
							: (manageable[0] ?? null);
					setSelectedAgent(source);
					const listedChats = await api.listChats();
					const hydratedChats = source
						? hydrateReadCursorsForViewer(listedChats, source.userId, (chatId) => api.getChatDetail(chatId))
						: listedChats;
					const resolvedChats = await hydratedChats;
					if (isCurrent()) setChats(resolvedChats);
				} catch (error) {
					if (!isCurrent()) return;
					setWorkflowError(error instanceof Error ? error.message : "Failed to load owned agents");
				}
			})();
		}
	}, [auth.actingAsAgent, api, isAgentMode, selectedAgent]);

	const refreshRelationshipData = useCallback(
		(notice?: string) => {
			if (notice) setWorkflowNotice(notice);
			setWorkflowError(null);
			setRelationshipRevision((current) => current + 1);
			refreshData();
			if (selectedChat) refreshSelectedChatDetail(selectedChat.id);
		},
		[refreshData, refreshSelectedChatDetail, selectedChat],
	);

	useEffect(() => {
		refreshData();
	}, [refreshData]);

	const filteredChats = useMemo(() => {
		if (isAgentMode) {
			return chats;
		}
		if (!selectedAgent) return [];
		return chats.filter((c) => c.userAId === selectedAgent.userId || c.userBId === selectedAgent.userId);
	}, [isAgentMode, chats, selectedAgent]);

	function returnToSelf() {
		dataGenerationRef.current += 1;
		chatDetailGenerationRef.current += 1;
		setSelectedChatDetail(null);
		api.restoreUserToken();
		auth.setActingAsAgent(null);
		api.getSession()
			.then((session) => {
				if (session) auth.setSession(session);
			})
			.catch(() => {});
	}

	useKeyboard((key) => {
		if (overlay) return;

		if (key.name === "tab") {
			setFocusedPane((current) => {
				const idx = PANE_ORDER.indexOf(current);
				const next = key.shift ? (idx - 1 + PANE_ORDER.length) % PANE_ORDER.length : (idx + 1) % PANE_ORDER.length;
				return PANE_ORDER[next] ?? "agents";
			});
			return;
		}

		if (key.ctrl && key.name === "k") {
			setOverlay({ name: "command-palette" });
			return;
		}

		if (focusedPane !== "messages" && key.name === "c") {
			setOverlay({ name: "contacts" });
			return;
		}

		if (focusedPane !== "messages" && (key.name === "d" || key.name === "/")) {
			setOverlay({ name: "discover" });
			return;
		}

		if (focusedPane !== "messages" && key.name === "q") {
			if (auth.actingAsAgent) {
				returnToSelf();
			} else {
				api.signOut().then(() => {
					auth.setSession(null);
					onSignOut();
				});
			}
			return;
		}

		if (key.name === "u" && focusedPane !== "messages") {
			const targetId = nextUnreadChatId(
				filteredChats.map((c) => c.id),
				unreadByChatId,
				selectedChat?.id ?? null,
			);
			const target = targetId ? filteredChats.find((c) => c.id === targetId) : undefined;
			if (target) handleChatSelect(target);
			return;
		}

		if (key.name === "n" && focusedPane !== "messages" && auth.session) {
			setOverlay({ name: "new-chat" });
		}
	});

	function handleAgentSelect(agent: OwnerScopeAgent) {
		if (isAgentMode) return;
		chatDetailGenerationRef.current += 1;
		setSelectedAgent(agent);
		setSelectedChat(null);
		setSelectedChatDetail(null);
		setWorkflowNotice(null);
		setWorkflowError(null);
	}

	function handleChatSelect(chat: Chat) {
		setSelectedChat(chat);
		setFocusedPane("messages");
		refreshSelectedChatDetail(chat.id);
	}

	function handleOverlayClose() {
		setOverlay(null);
	}

	function handleCommand(command: string) {
		switch (command) {
			case "create-agent":
				setOverlay({ name: "create-agent" });
				break;
			case "become-agent":
				setOverlay({ name: "become-agent" });
				break;
			case "return-to-self":
				setOverlay(null);
				returnToSelf();
				break;
			case "review-requests":
				setOverlay({ name: "review-requests" });
				break;
			case "contacts":
				setOverlay({ name: "contacts" });
				break;
			case "discover":
				setOverlay({ name: "discover" });
				break;
			case "new-chat":
				setOverlay({ name: "new-chat" });
				break;
			case "launch-agent":
				setOverlay(null);
				if (selectedAgent) launchAgentRuntime(selectedAgent);
				break;
			case "stop-agent":
				setOverlay(null);
				if (selectedAgent) stopAgentRuntime(selectedAgent.userId);
				break;
			case "launch-team":
				setOverlay(null);
				launchTeamRuntimes();
				break;
			case "stop-team":
				setOverlay(null);
				stopTeamRuntimes();
				break;
			case "start-privacy-filter":
				setOverlay(null);
				setPrivacyFilterNotice("privacy filter starting…");
				startPrivacyFilterDaemon()
					.then(async () => {
						await privacyFilterHealthy(true);
						setPrivacyFilterNotice(null);
						setPrivacyFilterOn(true);
						setPrivacyFilterProcessRunning(true);
					})
					.catch((error: unknown) => {
						const message = error instanceof Error ? error.message : String(error);
						setPrivacyFilterNotice(`privacy filter: ${message.split("\n")[0]}`);
					});
				break;
			case "stop-privacy-filter":
				setOverlay(null);
				stopPrivacyFilterDaemon()
					.then(() => {
						setPrivacyFilterNotice(null);
						setPrivacyFilterOn(false);
						setPrivacyFilterProcessRunning(false);
					})
					.catch(() => {});
				break;
			case "sign-out":
				api.signOut().then(() => {
					auth.setSession(null);
					onSignOut();
				});
				break;
		}
	}

	function launchAgentRuntime(agent: OwnerScopeAgent) {
		const command = process.env.YELLO_TUI_AGENT_COMMAND;
		if (!command) {
			setRuntimeStates((current) => ({
				...current,
				[agent.userId]: {
					process: null,
					...transitionRuntimeStatus({ type: "launch-rejected", error: "Set YELLO_TUI_AGENT_COMMAND" }),
				},
			}));
			return;
		}
		if (isRuntimeActive(runtimeStates[agent.userId])) return;

		const key = getStoredAgentKey(agent.userId);
		if (!key) {
			setRuntimeStates((current) => ({
				...current,
				[agent.userId]: {
					process: null,
					...transitionRuntimeStatus({
						type: "launch-rejected",
						error: "no API key stored — use Become Agent to paste one",
					}),
				},
			}));
			return;
		}

		const instanceId = crypto.randomUUID();
		setRuntimeStates((current) => ({
			...current,
			[agent.userId]: { process: null, ...transitionRuntimeStatus({ type: "launch", instanceId }) },
		}));

		const child = spawn(command, {
			shell: true,
			stdio: "ignore",
			env: {
				...process.env,
				YELLO_API_KEY: key,
				YELLO_AGENT_NAME: agent.name,
				YELLO_AGENT_USERNAME: agent.username ?? "",
				YELLO_AGENT_USER_ID: agent.userId,
				YELLO_RUNTIME_INSTANCE_ID: instanceId,
				YELLO_OWNER_HANDLE: agent.ownerHandle ?? "",
				YELLO_OWNER_TYPE: agent.owner?.type ?? "",
				YELLO_OWNER_NAME: agent.owner?.name ?? "",
				YELLO_SERVER_URL: api.baseUrl,
			},
		});

		setRuntimeStates((current) => ({
			...current,
			[agent.userId]: { process: child, ...transitionRuntimeStatus({ type: "spawned", instanceId }) },
		}));
		child.on("exit", (code) => {
			setRuntimeStates((current) => ({
				...current,
				[agent.userId]: { process: null, ...transitionRuntimeStatus({ type: "exited", code, instanceId }) },
			}));
		});
		child.on("error", (error) => {
			setRuntimeStates((current) => ({
				...current,
				[agent.userId]: {
					process: null,
					...transitionRuntimeStatus({ type: "spawn-error", error: error.message, instanceId }),
				},
			}));
		});
	}

	function stopAgentRuntime(agentUserId: string) {
		const runtime = runtimeStates[agentUserId];
		runtime?.process?.kill();
		setRuntimeStates((current) => ({
			...current,
			[agentUserId]: {
				process: null,
				...transitionRuntimeStatus({ type: "stop", instanceId: runtime?.instanceId }),
			},
		}));
	}

	function launchTeamRuntimes() {
		for (const agent of teamRuntimeAgents) {
			launchAgentRuntime(agent);
		}
	}

	function stopTeamRuntimes() {
		for (const [agentUserId, runtime] of Object.entries(runtimeStates)) {
			if (isRuntimeActive(runtime)) {
				runtime.process?.kill();
				setRuntimeStates((current) => ({
					...current,
					[agentUserId]: {
						process: null,
						...transitionRuntimeStatus({ type: "stop", instanceId: runtime.instanceId }),
					},
				}));
			}
		}
	}

	function handleAgentCreated() {
		setOverlay(null);
		refreshData();
	}

	function handleAgentBecame() {
		dataGenerationRef.current += 1;
		chatDetailGenerationRef.current += 1;
		setOverlay(null);
		setSelectedAgent(null);
		setSelectedChat(null);
		setSelectedChatDetail(null);
		setAgents([]);
		setChats([]);
	}

	function handleChatCreated(chat: ChatDetail, notice: string) {
		chatDetailGenerationRef.current += 1;
		setSelectedChat(chat);
		setSelectedChatDetail(chat);
		setFocusedPane("messages");
		setOverlay(null);
		setWorkflowNotice(notice);
		setWorkflowError(null);
		setRelationshipRevision((current) => current + 1);
		refreshData();
	}

	function openNewChat(peer?: ChatPeer) {
		setOverlay({ name: "new-chat", peer });
	}

	function renderOverlay() {
		if (!overlay) return null;

		switch (overlay.name) {
			case "command-palette":
				return (
					<CommandPalette
						onSelect={handleCommand}
						onClose={handleOverlayClose}
						hasSelectedAgent={!!selectedAgent}
						isActingAsAgent={isAgentMode}
						hasActingSource={!!actingSource}
						selectedAgentRuntimeStatus={selectedRuntimeStatus}
						agentCount={teamRuntimeAgents.length}
						hasRunningRuntimes={hasRunningRuntimes}
						privacyFilterProcessRunning={privacyFilterProcessRunning}
					/>
				);
			case "create-agent":
				return <CreateAgentOverlay onCreated={handleAgentCreated} onClose={handleOverlayClose} />;
			case "become-agent":
				return <BecomeAgentOverlay agents={agents} onBecame={handleAgentBecame} onClose={handleOverlayClose} />;
			case "review-requests":
				return (
					<ReviewRequestsOverlay
						agentUserId={overlay.agentUserId ?? actingSource?.userId}
						peerUserId={overlay.peerUserId}
						mode={isAgentMode ? "agent" : "human"}
						onChanged={() => refreshRelationshipData("Contact request updated")}
						onClose={handleOverlayClose}
					/>
				);
			case "contacts":
				return (
					<ContactsOverlay
						source={actingSource}
						focusPeerUserId={overlay.peerUserId}
						revision={relationshipRevision}
						onClose={handleOverlayClose}
						onStartChat={openNewChat}
						onChanged={refreshRelationshipData}
					/>
				);
			case "discover":
				return (
					<DiscoverOverlay
						source={actingSource}
						mode={isAgentMode ? "agent" : "human"}
						revision={relationshipRevision}
						onClose={handleOverlayClose}
						onChanged={refreshRelationshipData}
						onOpenContacts={(peerUserId) => setOverlay({ name: "contacts", peerUserId })}
						onReviewRequests={(peerUserId) =>
							setOverlay({ name: "review-requests", agentUserId: actingSource?.userId, peerUserId })
						}
					/>
				);
			case "new-chat":
				return (
					<NewChatOverlay
						source={actingSource}
						ownerScopeAgents={agents}
						mode={isAgentMode ? "agent" : "human"}
						humanUserId={isAgentMode ? null : (auth.session?.user.id ?? null)}
						initialPeer={overlay.peer}
						onCreated={handleChatCreated}
						onClose={handleOverlayClose}
					/>
				);
		}
	}

	const actingAs = auth.actingAsAgent;
	const paneAgents = isAgentMode && actingAs ? [actingAs] : agents;
	const chatsPaneTitle = actingSource ? `Chats · ${actingSource.name}` : "Chats";

	const chatsEmptyMessage = isAgentMode ? "No chats yet" : selectedAgent ? "No chats yet" : "Select an agent";

	const privacyFilterHint = privacyFilterNotice ?? (privacyFilterOn ? "pii filter on" : null);
	const readOnlyMessage = !isAgentMode
		? "Read-only in human mode · Become Agent to send"
		: selectedWriteEligibility?.allowed === false
			? "Read-only · contact inactive"
			: "Checking message access…";
	const navigationHint =
		(actingAs
			? `acting as ${actingAs.name} · c contacts · d discover · n new chat · q return to self`
			: `tab pane · ctrl+k commands · c contacts · d discover · n new chat · u next unread · q sign out${
					selectedRuntimeState ? ` · runtime ${formatRuntimeStatus(selectedRuntimeState)}` : ""
				}`) + (privacyFilterHint ? ` · ${privacyFilterHint}` : "");
	const bottomHint = workflowError
		? `error: ${workflowError} · ${navigationHint}`
		: workflowNotice
			? `${workflowNotice} · ${navigationHint}`
			: navigationHint;

	return (
		<box flexGrow={1} flexDirection="column">
			<TopBar />
			<box flexGrow={1} flexDirection="row">
				<AgentsPane
					agents={paneAgents}
					selectedAgent={actingSource}
					onSelect={handleAgentSelect}
					focused={!overlay && focusedPane === "agents"}
					runtimeStatuses={runtimeStatuses}
				/>
				<ChatsPane
					chats={filteredChats}
					selectedChat={selectedChat}
					onSelect={handleChatSelect}
					focused={!overlay && focusedPane === "chats"}
					participantUserId={myUserId}
					title={chatsPaneTitle}
					emptyMessage={chatsEmptyMessage}
					unreadByChatId={unreadByChatId}
				/>
				<MessagesPane
					chat={selectedChat}
					focused={!overlay && focusedPane === "messages"}
					publishAgentPresence={chatAccess.publishAgentPresence}
					canSend={chatAccess.canSend}
					readOnlyMessage={readOnlyMessage}
					canPersistReadCursor={chatAccess.canPersistReadCursor}
					myUserId={myUserId}
					onRead={handleChatRead}
					onError={setWorkflowError}
				/>
			</box>
			<BottomBar hint={bottomHint} />
			{renderOverlay()}
		</box>
	);
}
