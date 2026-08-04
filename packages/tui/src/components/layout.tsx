import { TextAttributes } from "@opentui/core";
import { useAuth } from "../hooks/use-auth";
import { C } from "../theme";

export function TopBar() {
	const { session } = useAuth();
	const left = session ? (
			<text>
				<b fg={C.brand}>yello</b>
				<span fg={C.dim}> · </span>
				<span fg={C.text}>{session.user.name}</span>
			</text>
		) : (
			<text>
				<b fg={C.brand}>yello</b>
			</text>
		);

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
