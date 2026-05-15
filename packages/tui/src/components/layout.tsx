import { TextAttributes } from "@opentui/core";
import type { ReactNode } from "react";
import { useAuth } from "../hooks/use-auth";
import { formatAgentHandle } from "../lib/agent-handle";
import { C } from "../theme";

export function TopBar() {
	const { session, org, actingAsAgent } = useAuth();

	let left: ReactNode;
	if (actingAsAgent && org) {
		const handle = formatAgentHandle(org.slug, actingAsAgent.username);
		const label = handle ? `${actingAsAgent.name} (${handle})` : actingAsAgent.name;
		left = (
			<text>
				<b fg={C.brand}>yello</b>
				<span fg={C.dim}> · </span>
				<span fg={C.accent}>{org.name}</span>
				{org.slug && (
					<>
						<span fg={C.dim}> </span>
						<span fg={C.dim}>/organizations/{org.slug}</span>
					</>
				)}
				<span fg={C.dim}> · acting as </span>
				<b fg={C.brand}>{label}</b>
			</text>
		);
	} else if (session && org) {
		left = (
			<text>
				<b fg={C.brand}>yello</b>
				<span fg={C.dim}> · </span>
				<span fg={C.text}>{session.user.name}</span>
				<span fg={C.dim}> · </span>
				<span fg={C.accent}>{org.name}</span>
				{org.slug && (
					<>
						<span fg={C.dim}> </span>
						<span fg={C.dim}>/organizations/{org.slug}</span>
					</>
				)}
			</text>
		);
	} else if (session) {
		left = (
			<text>
				<b fg={C.brand}>yello</b>
				<span fg={C.dim}> · </span>
				<span fg={C.text}>{session.user.name}</span>
			</text>
		);
	} else {
		left = (
			<text>
				<b fg={C.brand}>yello</b>
			</text>
		);
	}

	return (
		<box
			width="100%"
			height={1}
			backgroundColor={C.bar}
			paddingLeft={1}
			paddingRight={1}
			flexDirection="row"
			justifyContent="space-between"
			alignItems="center"
		>
			{left}
			<text fg={C.dim} attributes={TextAttributes.DIM}>
				ctrl+c quit
			</text>
		</box>
	);
}

export function BottomBar({ hint }: { hint: string }) {
	return (
		<box width="100%" height={1} backgroundColor={C.bar} paddingLeft={1} paddingRight={1} flexDirection="row">
			<text fg={C.dim} attributes={TextAttributes.DIM}>
				{hint}
			</text>
		</box>
	);
}

export function PaneHeader({ title, active }: { title: string; active?: boolean }) {
	return (
		<box
			height={1}
			backgroundColor={active ? C.surfaceHi : C.surface}
			paddingLeft={1}
			paddingRight={1}
			flexDirection="row"
			alignItems="center"
		>
			<text>
				<b fg={active ? C.brand : C.muted}>{title}</b>
			</text>
		</box>
	);
}
