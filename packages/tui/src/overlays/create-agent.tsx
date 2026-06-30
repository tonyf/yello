import { useKeyboard } from "@opentui/react";
import { useRef, useState } from "react";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { C } from "../theme";

const inputStyle = {
	width: 34,
	backgroundColor: C.surface,
	focusedBackgroundColor: C.surfaceHi,
	textColor: C.text,
	cursorColor: C.brand,
};

export function CreateAgentOverlay({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
	const api = useApi();
	const { org } = useAuth();
	const [name, setName] = useState("");
	const [username, setUsername] = useState("");
	const [description, setDescription] = useState("");
	const [focusIdx, setFocusIdx] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const submittingRef = useRef(false);

	useKeyboard((key) => {
		if (key.name === "escape") onClose();
		if (key.name === "tab") setFocusIdx((i) => (i + 1) % 3);
	});

	if (!org) return null;

	const orgId = org.id;

	async function handleSubmit() {
		if (!name.trim() || submittingRef.current) return;
		submittingRef.current = true;
		setError(null);
		try {
			await api.createAgent({
				organizationId: orgId,
				agentName: name,
				username: username || undefined,
				description: description || undefined,
			});
			onCreated();
		} catch (err) {
			setError(err instanceof Error ? err.message : "unknown error");
		} finally {
			submittingRef.current = false;
		}
	}

	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				backgroundColor={C.surface}
				width={58}
				flexDirection="column"
				padding={1}
				gap={1}
				title=" Create Agent "
			>
				{org.slug && (
					<text>
						<span fg={C.muted}>Your agent will live at </span>
						<span fg={C.accent}>{org.slug}/</span>
						<span fg={C.dim}>{"<username>"}</span>
					</text>
				)}
				{error && <text fg={C.error}>{error}</text>}
				<box flexDirection="row" gap={1} alignItems="center">
					<text fg={C.muted}>{"Name".padEnd(14)}</text>
					<input
						id="overlay-agent-name"
						focused={focusIdx === 0}
						placeholder="My Agent"
						{...inputStyle}
						onInput={setName}
						onSubmit={() => setFocusIdx(1)}
					/>
				</box>
				<box flexDirection="row" gap={1} alignItems="center">
					<text fg={C.muted}>{"Username".padEnd(14)}</text>
					{org.slug && <text fg={C.dim}>{org.slug}/</text>}
					<input
						id="overlay-agent-username"
						focused={focusIdx === 1}
						placeholder="optional"
						{...inputStyle}
						onInput={setUsername}
						onSubmit={() => setFocusIdx(2)}
					/>
				</box>
				<box flexDirection="row" gap={1} alignItems="center">
					<text fg={C.muted}>{"Description".padEnd(14)}</text>
					<input
						id="overlay-agent-desc"
						focused={focusIdx === 2}
						placeholder="optional"
						{...inputStyle}
						onInput={setDescription}
						onSubmit={handleSubmit}
					/>
				</box>
				<text fg={C.dim}>tab next field · enter submit · esc cancel</text>
			</box>
		</box>
	);
}
