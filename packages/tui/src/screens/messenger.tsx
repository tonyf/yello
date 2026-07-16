import { type ChildProcess, spawn } from "node:child_process";
import { useKeyboard } from "@opentui/react";
import {
	type Agent,
	type Chat,
	getPrivacyFilterStatus,
	startPrivacyFilterDaemon,
	stopPrivacyFilterDaemon,
} from "@yellobook/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BottomBar, TopBar } from "../components/layout";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { getStoredAgentKey } from "../lib/agent-keys";
import { resolveChatParticipantUserId } from "../lib/chat-participant";
import { privacyFilterHealthy } from "../lib/privacy-filter";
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
import { CreateAgentOverlay } from "../overlays/create-agent";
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

	const [agents, setAgents] = useState<Agent[]>([]);
	const [chats, setChats] = useState<Chat[]>([]);
	const [selectedAgent, setSelectedAgent] = useState<Agent | null>(null);
	const chatParticipantUserId =
		resolveChatParticipantUserId({
			actingAsAgentUserId: auth.actingAsAgent?.userId ?? null,
			selectedManagedAgentUserId: selectedAgent?.userId ?? null,
		}) ?? "";
	const [selectedChat, setSelectedChat] = useState<Chat | null>(null);
	const [focusedPane, setFocusedPane] = useState<FocusedPane>("agents");
	const [overlay, setOverlay] = useState<Overlay>(null);
	const [runtimeStates, setRuntimeStates] = useState<Record<string, RuntimeState>>({});
	const [latestSeqNums, setLatestSeqNums] = useState<Record<string, number>>({});
	const [localReadCursors, setLocalReadCursors] = useState<Record<string, number>>({});
	const [unreadViewerId, setUnreadViewerId] = useState(chatParticipantUserId);
	const [privacyFilterOn, setPrivacyFilterOn] = useState(false);
	const [privacyFilterProcessRunning, setPrivacyFilterProcessRunning] = useState(false);
	const [privacyFilterNotice, setPrivacyFilterNotice] = useState<string | null>(null);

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
	if (unreadViewerId !== chatParticipantUserId) {
		setUnreadViewerId(chatParticipantUserId);
		setLatestSeqNums({});
		setLocalReadCursors({});
	}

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
			const serverCursor = readCursorForViewer(chat, chatParticipantUserId, auth.session?.user.id ?? null);
			const cursor = Math.max(serverCursor ?? -1, localReadCursors[chat.id] ?? -1);
			result[chat.id] = computeUnread(latestSeqNums[chat.id], cursor >= 0 ? cursor : null);
		}
		return result;
	}, [auth.session?.user.id, chats, latestSeqNums, localReadCursors, chatParticipantUserId]);

	const handleChatRead = useCallback((chatId: string, seqNum: number) => {
		setLatestSeqNums((current) => ((current[chatId] ?? -1) >= seqNum ? current : { ...current, [chatId]: seqNum }));
		setLocalReadCursors((current) =>
			(current[chatId] ?? -1) >= seqNum ? current : { ...current, [chatId]: seqNum },
		);
	}, []);

	const refreshData = useCallback(() => {
		if (isAgentMode && auth.actingAsAgent) {
			api.listChats()
				.then(setChats)
				.catch(() => {});
			api.listOwnerScopeAgents()
				.then(setAgents)
				.catch(() => {});
		} else {
			api.listOwnerScopeAgents()
				.then(async (result) => {
					setAgents(result);
					const source =
						selectedAgent && result.some((agent) => agent.userId === selectedAgent.userId)
							? selectedAgent
							: (result[0] ?? null);
					setSelectedAgent(source);
					const listedChats = await api.listChats();
					return source
						? hydrateReadCursorsForViewer(listedChats, source.userId, (chatId) => api.getChatDetail(chatId))
						: listedChats;
				})
				.then(setChats)
				.catch(() => {});
		}
	}, [auth.actingAsAgent, api, selectedAgent, isAgentMode]);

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
		api.restoreUserToken();
		auth.setActingAsAgent(null);
		api.getSession()
			.then((session) => {
				if (session) auth.setSession(session);
			})
			.catch(() => {});
		refreshData();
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
			if (!isAgentMode) setOverlay({ name: "new-chat" });
		}
	});

	function handleAgentSelect(agent: Agent) {
		setSelectedAgent(agent);
		setSelectedChat(null);
	}

	function handleChatSelect(chat: Chat) {
		setSelectedChat(chat);
		setFocusedPane("messages");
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
			case "new-chat":
				if (!isAgentMode) setOverlay({ name: "new-chat" });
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

	function launchAgentRuntime(agent: Agent) {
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
		for (const agent of agents) {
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
		setOverlay(null);
		setSelectedAgent(null);
		setSelectedChat(null);
		setAgents([]);
		setChats([]);
		refreshData();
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
						selectedAgentRuntimeStatus={selectedRuntimeStatus}
						agentCount={agents.length}
						hasRunningRuntimes={hasRunningRuntimes}
						privacyFilterProcessRunning={privacyFilterProcessRunning}
					/>
				);
			case "create-agent":
				return <CreateAgentOverlay onCreated={handleAgentCreated} onClose={handleOverlayClose} />;
			case "become-agent":
				return <BecomeAgentOverlay agents={agents} onBecame={handleAgentBecame} onClose={handleOverlayClose} />;
			case "review-requests":
				return <ReviewRequestsOverlay onChanged={refreshData} onClose={handleOverlayClose} />;
			case "new-chat":
				return (
					<NewChatOverlay
						agents={agents}
						source={selectedAgent}
						onClose={handleOverlayClose}
						onCreated={(result) => {
							setOverlay(null);
							api.listChats()
								.then(setChats)
								.catch(() => {});
							api.getChatDetail(result.id)
								.then((chat) => {
									setSelectedChat(chat);
									setFocusedPane("messages");
								})
								.catch(() => {});
						}}
					/>
				);
		}
	}

	const actingAs = auth.actingAsAgent;
	const chatsPaneTitle = isAgentMode ? "Chats" : selectedAgent ? `Chats · ${selectedAgent.name}` : "Chats";

	const chatsEmptyMessage = isAgentMode ? "No chats yet" : selectedAgent ? "No chats yet" : "Select an agent";

	const privacyFilterHint = privacyFilterNotice ?? (privacyFilterOn ? "pii filter on" : null);
	const bottomHint =
		(actingAs
			? `acting as ${actingAs.name} · q return to self · tab pane · ctrl+k commands`
			: `tab pane · ctrl+k commands · n new chat · u next unread · q sign out${
					selectedRuntimeState ? ` · runtime ${formatRuntimeStatus(selectedRuntimeState)}` : ""
				}`) + (privacyFilterHint ? ` · ${privacyFilterHint}` : "");

	return (
		<box flexGrow={1} flexDirection="column">
			<TopBar />
			<box flexGrow={1} flexDirection="row">
				<AgentsPane
					agents={agents}
					selectedAgent={selectedAgent}
					onSelect={handleAgentSelect}
					focused={!overlay && focusedPane === "agents"}
					runtimeStatuses={runtimeStatuses}
				/>
				<ChatsPane
					chats={filteredChats}
					selectedChat={selectedChat}
					onSelect={handleChatSelect}
					focused={!overlay && focusedPane === "chats"}
					participantUserId={chatParticipantUserId}
					title={chatsPaneTitle}
					emptyMessage={chatsEmptyMessage}
					unreadByChatId={unreadByChatId}
				/>
				<MessagesPane
					chat={selectedChat}
					focused={!overlay && focusedPane === "messages"}
					publishAgentPresence={isAgentMode}
					participantUserId={chatParticipantUserId}
					onRead={handleChatRead}
				/>
			</box>
			<BottomBar hint={bottomHint} />
			{renderOverlay()}
		</box>
	);
}
