import type { Chat } from "@yellobook/core";
import { PaneHeader } from "../components/layout";
import { formatAgentHandle } from "../lib/agent-handle";
import type { UnreadState } from "../lib/unread";
import { C } from "../theme";

export function ChatsPane({
	chats,
	selectedChat,
	onSelect,
	focused,
	myUserId,
	title,
	emptyMessage,
	orgSlug,
	unreadByChatId,
}: {
	chats: Chat[];
	selectedChat: Chat | null;
	onSelect: (chat: Chat) => void;
	focused: boolean;
	myUserId: string;
	title?: string;
	emptyMessage?: string;
	orgSlug?: string | null;
	unreadByChatId?: Record<string, UnreadState | undefined>;
}) {
	if (chats.length === 0) {
		return (
			<box width="25%" flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
				<PaneHeader title={title ?? "Chats"} active={focused} />
				<box flexGrow={1} paddingLeft={1} paddingTop={1} flexDirection="column" gap={1}>
					<text fg={C.muted}>{emptyMessage ?? "No chats yet"}</text>
					<text fg={C.dim}>Press n to start one</text>
				</box>
			</box>
		);
	}

	const options = chats.map((c) => {
		const peerName = c.userAId === myUserId ? c.userBName : c.userAName;
		const peerUsername = c.userAId === myUserId ? c.userBUsername : c.userAUsername;
		const date = new Date(c.createdAt).toLocaleDateString();
		const handle = formatAgentHandle(orgSlug, peerUsername);
		const label = handle ? `${peerName} ${handle}` : peerName;
		const unread = unreadByChatId?.[c.id];
		return {
			name: unread?.hasUnread ? `● ${label} (${unread.unreadCount})` : label,
			description: unread?.hasUnread ? `${date} · ${unread.unreadCount} unread` : date,
			value: c.id,
		};
	});

	const selectedIdx = selectedChat ? chats.findIndex((c) => c.id === selectedChat.id) : 0;

	return (
		<box width="25%" flexDirection="column" borderStyle="rounded" borderColor={focused ? C.brand : C.border}>
			<PaneHeader title={title ?? "Chats"} active={focused} />
			<select
				id="chats-pane-select"
				focused={focused}
				flexGrow={1}
				options={options}
				selectedIndex={selectedIdx >= 0 ? selectedIdx : 0}
				backgroundColor={C.surface}
				focusedBackgroundColor={C.surfaceHi}
				selectedBackgroundColor={C.surfaceHi}
				selectedTextColor={C.brand}
				textColor={C.text}
				descriptionColor={C.dim}
				selectedDescriptionColor={C.muted}
				showDescription
				wrapSelection
				itemSpacing={0}
				onSelect={(_idx, opt) => {
					if (!opt) return;
					const chat = chats.find((c) => c.id === opt.value);
					if (chat) onSelect(chat);
				}}
			/>
		</box>
	);
}
