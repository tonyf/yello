import { useTerminalDimensions } from "@opentui/react";
import type { ReactNode } from "react";
import { C } from "../theme";

export function useModalSize(maxWidth = 72) {
	const terminal = useTerminalDimensions();
	const width = Math.max(1, Math.min(maxWidth, terminal.width - 2));
	const compact = terminal.width < 70 || terminal.height < 20;
	return {
		terminal,
		width,
		innerWidth: Math.max(1, width - 4),
		listHeight: Math.max(3, Math.min(compact ? 7 : 16, terminal.height - 12)),
		compact,
		tooSmall: terminal.width < 34 || terminal.height < 12,
	};
}

export function ModalFrame({
	title,
	width,
	tooSmall,
	children,
}: {
	title: string;
	width: number;
	tooSmall: boolean;
	children: ReactNode;
}) {
	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				backgroundColor={C.surface}
				width={width}
				flexDirection="column"
				padding={1}
				gap={1}
				title={` ${title} `}
			>
				{tooSmall ? <text fg={C.muted}>Resize the terminal to continue · esc close</text> : children}
			</box>
		</box>
	);
}
