import { useKeyboard } from "@opentui/react";
import type { Contact, OwnerScopeAgent } from "@yellobook/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ModalFrame, useModalSize } from "../components/modal-frame";
import { useApi } from "../hooks/use-api";
import { type ChatPeer, contactChatPeer, contactPolicySummary } from "../lib/relationship-workflow";
import { C } from "../theme";

type FocusTarget = "query" | "results";

function contactLabel(contact: Contact) {
	return contact.available
		? `${contact.peer.name} · ${contact.peer.handle}`
		: `Unavailable · ${contact.contactAgentUserId}`;
}

function contactDescription(contact: Contact) {
	if (!contact.available) return contactPolicySummary(contact);
	return `${contact.peer.owner.name} · ${contactPolicySummary(contact)}`;
}

export function ContactsOverlay({
	source,
	focusPeerUserId,
	revision,
	onClose,
	onStartChat,
	onChanged,
}: {
	source: OwnerScopeAgent | null;
	focusPeerUserId?: string;
	revision: number;
	onClose: () => void;
	onStartChat: (peer: ChatPeer) => void;
	onChanged: (notice: string) => void;
}) {
	const api = useApi();
	const size = useModalSize(72);
	const [focus, setFocus] = useState<FocusTarget>("query");
	const [query, setQuery] = useState("");
	const [contacts, setContacts] = useState<Contact[]>([]);
	const [cursor, setCursor] = useState<string | null>(null);
	const [hasMore, setHasMore] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [selectedIndex, setSelectedIndex] = useState(0);
	const [confirming, setConfirming] = useState(false);
	const generation = useRef(0);
	const contactsRef = useRef<Contact[]>([]);

	const selected =
		focusPeerUserId && contacts.findIndex((item) => item.contactAgentUserId === focusPeerUserId) < 0
			? null
			: (contacts[selectedIndex] ?? null);

	const load = useCallback(
		async (nextCursor?: string) => {
			if (!source) return;
			const requestGeneration = ++generation.current;
			setLoading(true);
			setError(null);
			try {
				let pageCursor = nextCursor;
				const merged = nextCursor ? [...contactsRef.current] : [];
				while (true) {
					const page = await api.listContacts({
						agentUserId: source.userId,
						q: query.trim() || undefined,
						cursor: pageCursor,
						limit: 20,
					});
					if (requestGeneration !== generation.current) return;
					for (const contact of page.data) {
						const index = merged.findIndex((item) => item.contactAgentUserId === contact.contactAgentUserId);
						if (index >= 0) merged[index] = contact;
						else merged.push(contact);
					}

					const focusedIndex = focusPeerUserId
						? merged.findIndex((item) => item.contactAgentUserId === focusPeerUserId)
						: -1;
					const shouldContinueForRoutedContact =
						!nextCursor && !!focusPeerUserId && focusedIndex < 0 && page.page.hasMore && !!page.page.cursor;
					if (shouldContinueForRoutedContact) {
						pageCursor = page.page.cursor ?? undefined;
						continue;
					}

					contactsRef.current = merged;
					setContacts(merged);
					setCursor(page.page.cursor);
					setHasMore(page.page.hasMore);
					if (focusedIndex >= 0) setSelectedIndex(focusedIndex);
					else if (!focusPeerUserId) setSelectedIndex(0);
					else {
						setSelectedIndex(-1);
						setError("Requested contact is no longer available");
					}
					break;
				}
			} catch (err) {
				if (requestGeneration === generation.current) {
					setError(err instanceof Error ? err.message : "Failed to load contacts");
				}
			} finally {
				if (requestGeneration === generation.current) setLoading(false);
			}
		},
		[api, focusPeerUserId, query, source],
	);

	useEffect(() => {
		void revision;
		const timer = setTimeout(() => void load(), 250);
		return () => clearTimeout(timer);
	}, [load, revision]);

	useEffect(() => {
		if (!focusPeerUserId) return;
		const focusedIndex = contacts.findIndex((item) => item.contactAgentUserId === focusPeerUserId);
		if (focusedIndex >= 0) setSelectedIndex(focusedIndex);
	}, [contacts, focusPeerUserId]);

	async function removeSelected() {
		if (!source || !selected || loading) return;
		setLoading(true);
		setError(null);
		try {
			const result = await api.removeContact({
				agentUserId: source.userId,
				contactAgentUserId: selected.contactAgentUserId,
			});
			setConfirming(false);
			onChanged(
				`${result.removed ? "Contact removed" : "Contact already absent"}. History stays readable; reconnect to write again.`,
			);
			await load();
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to remove contact");
		} finally {
			setLoading(false);
		}
	}

	useKeyboard((key) => {
		if (key.name === "escape") {
			if (confirming) setConfirming(false);
			else onClose();
			return;
		}
		// ModalFrame hides every contact and confirmation control at this size.
		// Do not let invisible keyboard state mutate or remove a contact.
		if (size.tooSmall) return;
		if (confirming) {
			if (key.name === "y") void removeSelected();
			return;
		}
		if (key.name === "tab") {
			setFocus((current) => (current === "query" ? "results" : "query"));
			return;
		}
		if (focus === "query") return;
		if (key.name === "l" && hasMore && cursor && !loading) void load(cursor);
		if (key.name === "n" && selected) {
			const peer = contactChatPeer(selected);
			if (peer) onStartChat(peer);
			else setError("This contact is unavailable and cannot start a chat");
		}
		if (key.name === "x" && selected) setConfirming(true);
	});

	const options = useMemo(
		() =>
			contacts.map((contact) => ({
				name: contactLabel(contact),
				description: contactDescription(contact),
				value: contact.contactAgentUserId,
			})),
		[contacts],
	);

	return (
		<ModalFrame title="Contacts" width={size.width} tooSmall={size.tooSmall}>
			{source ? (
				<>
					<text fg={C.muted}>acting as {source.handle ?? source.name}</text>
					{error && <text fg={C.error}>{error}</text>}
					{confirming && selected ? (
						<box flexDirection="column" gap={1}>
							<text fg={C.error}>Remove {contactLabel(selected)}?</text>
							<text fg={C.muted}>
								History remains readable. New messages and presence stop until reconnecting.
							</text>
							<text fg={C.dim}>y confirm · esc cancel</text>
						</box>
					) : (
						<>
							<input
								id="contacts-search"
								focused={focus === "query"}
								width={size.innerWidth}
								placeholder="Search accepted contacts"
								backgroundColor={C.surface}
								focusedBackgroundColor={C.surfaceHi}
								textColor={C.text}
								cursorColor={C.brand}
								onInput={setQuery}
								onSubmit={() => setFocus("results")}
							/>
							{loading && contacts.length === 0 ? (
								<text fg={C.muted}>Loading contacts…</text>
							) : contacts.length === 0 ? (
								<text fg={C.muted}>{query ? "No accepted contacts match" : "No accepted contacts yet"}</text>
							) : (
								<select
									id="contacts-results"
									focused={focus === "results"}
									width={size.innerWidth}
									height={Math.min(size.listHeight, Math.max(3, options.length * 2))}
									options={options}
									selectedIndex={selectedIndex}
									backgroundColor={C.surface}
									focusedBackgroundColor={C.surfaceHi}
									selectedBackgroundColor={C.surfaceHi}
									selectedTextColor={C.brand}
									textColor={C.text}
									descriptionColor={C.dim}
									selectedDescriptionColor={C.muted}
									showDescription={!size.compact}
									wrapSelection
									onChange={(index) => setSelectedIndex(index)}
									onSelect={() => {
										if (!selected) return;
										const peer = contactChatPeer(selected);
										if (peer) onStartChat(peer);
										else setError("This contact is unavailable and cannot start a chat");
									}}
								/>
							)}
							<text fg={C.dim}>tab focus · enter/n chat · x remove · l more · esc close</text>
						</>
					)}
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
