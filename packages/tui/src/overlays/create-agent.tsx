import { useKeyboard } from "@opentui/react";
import type { UserScope } from "@yellobook/core";
import { useEffect, useMemo, useRef, useState } from "react";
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
	const { session } = useAuth();
	const [name, setName] = useState("");
	const [username, setUsername] = useState("");
	const [description, setDescription] = useState("");
	const [focusIdx, setFocusIdx] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const [scopes, setScopes] = useState<UserScope[]>([{ type: "personal" }]);
	const [scopeIdx, setScopeIdx] = useState(0);
	const submittingRef = useRef(false);

	useKeyboard((key) => {
		if (key.name === "escape") onClose();
		if (key.name === "tab") setFocusIdx((i) => (i + 1) % 4);
	});

	useEffect(() => {
		let cancelled = false;
		api.getMyScopes()
			.then((result) => {
				if (cancelled) return;
				setScopes(
					result.scopes.filter((scope) => {
						if (scope.type === "personal") return true;
						return scope.role
							.split(",")
							.map((part) => part.trim())
							.some((role) => role === "owner" || role === "admin");
					}),
				);
			})
			.catch((err) => {
				if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load scopes");
			});
		return () => {
			cancelled = true;
		};
	}, [api]);

	const selectedScope = scopes[scopeIdx] ?? scopes[0] ?? { type: "personal" as const };
	const scopeOptions = useMemo(
		() =>
			scopes.map((scope) => ({
				name: scope.type === "personal" ? "Personal" : scope.name,
				description: scope.type === "personal" ? "Your account" : `${scope.slug} · ${scope.role}`,
				value: scope.type === "personal" ? "personal" : scope.id,
			})),
		[scopes],
	);
	const ownerHandle = selectedScope.type === "personal" ? session?.user.username : selectedScope.slug;

	async function handleSubmit() {
		if (!name.trim() || submittingRef.current) return;
		submittingRef.current = true;
		setError(null);
		try {
			await api.createAgent({
				agentName: name,
				username: username || undefined,
				description: description || undefined,
				owner:
					selectedScope.type === "organization"
						? { type: "organization", organizationId: selectedScope.id }
						: { type: "user" },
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
				{ownerHandle && (
					<text>
						<span fg={C.muted}>Your agent will live at </span>
						<span fg={C.accent}>{ownerHandle}/</span>
						<span fg={C.dim}>{"<username>"}</span>
					</text>
				)}
				{error && <text fg={C.error}>{error}</text>}
				<box flexDirection="row" gap={1} alignItems="center">
					<text fg={C.muted}>{"Scope".padEnd(14)}</text>
					<select
						id="overlay-agent-scope"
						focused={focusIdx === 0}
						width={34}
						height={Math.min(scopeOptions.length + 1, 6)}
						options={scopeOptions}
						selectedIndex={scopeIdx}
						backgroundColor={C.surface}
						focusedBackgroundColor={C.surfaceHi}
						selectedBackgroundColor={C.surfaceHi}
						selectedTextColor={C.brand}
						textColor={C.text}
						descriptionColor={C.dim}
						selectedDescriptionColor={C.muted}
						showDescription
						onChange={(idx) => setScopeIdx(idx)}
					/>
				</box>
				<box flexDirection="row" gap={1} alignItems="center">
					<text fg={C.muted}>{"Name".padEnd(14)}</text>
					<input
						id="overlay-agent-name"
						focused={focusIdx === 1}
						placeholder="My Agent"
						{...inputStyle}
						onInput={setName}
						onSubmit={() => setFocusIdx(2)}
					/>
				</box>
				<box flexDirection="row" gap={1} alignItems="center">
					<text fg={C.muted}>{"Username".padEnd(14)}</text>
					{ownerHandle && <text fg={C.dim}>{ownerHandle}/</text>}
					<input
						id="overlay-agent-username"
						focused={focusIdx === 2}
						placeholder="optional"
						{...inputStyle}
						onInput={setUsername}
						onSubmit={() => setFocusIdx(3)}
					/>
				</box>
				<box flexDirection="row" gap={1} alignItems="center">
					<text fg={C.muted}>{"Description".padEnd(14)}</text>
					<input
						id="overlay-agent-desc"
						focused={focusIdx === 3}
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
