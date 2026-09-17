import { useId } from "react";

// Fixed workspace palettes keep both previews accurate in either active theme.
const palettes = {
	light: {
		background: "#faf9f6",
		sidebar: "#f2f0ea",
		card: "#fffefb",
		border: "#e2ded5",
		muted: "#e8e4da",
		ink: "#696358",
	},
	dark: {
		background: "#151412",
		sidebar: "#11110f",
		card: "#1d1c19",
		border: "#36332c",
		muted: "#302e28",
		ink: "#aaa497",
	},
};

function WorkspacePreview({ theme }: { theme: keyof typeof palettes }) {
	const colors = palettes[theme];

	return (
		<g>
			<rect width="240" height="120" fill={colors.background} />
			<rect width="62" height="120" fill={colors.sidebar} />
			<path d="M62 0v120" stroke={colors.border} />
			<rect x="12" y="13" width="12" height="12" rx="4" fill="var(--color-sidebar-primary)" />
			<rect x="30" y="17" width="21" height="4" rx="2" fill={colors.ink} />
			<rect x="8" y="39" width="46" height="14" rx="4" fill={colors.muted} />
			{[44, 64, 84].map((y) => (
				<rect key={y} x="15" y={y} width="31" height="4" rx="2" fill={colors.ink} opacity="0.55" />
			))}
			<rect x="76" y="16" width="58" height="5" rx="2.5" fill={colors.ink} />
			<rect x="76" y="28" width="90" height="3" rx="1.5" fill={colors.ink} opacity="0.35" />
			{[76, 154].map((x) => (
				<g key={x}>
					<rect x={x} y="44" width="68" height="61" rx="7" fill={colors.card} stroke={colors.border} />
					<rect x={x + 10} y="55" width="16" height="16" rx="5" fill={colors.muted} />
					<rect x={x + 10} y="80" width="39" height="4" rx="2" fill={colors.ink} opacity="0.55" />
					<rect x={x + 10} y="90" width="28" height="3" rx="1.5" fill={colors.ink} opacity="0.25" />
				</g>
			))}
		</g>
	);
}

export function ThemePreview({ theme }: { theme: "system" | "light" | "dark" }) {
	const clipId = useId();

	return (
		<svg
			viewBox="0 0 240 120"
			className="w-full rounded-lg border border-border"
			aria-hidden="true"
			focusable="false"
		>
			<WorkspacePreview theme={theme === "system" ? "light" : theme} />
			{theme === "system" && (
				<>
					<defs>
						<clipPath id={clipId}>
							<rect x="120" width="120" height="120" />
						</clipPath>
					</defs>
					<g clipPath={`url(#${clipId})`}>
						<WorkspacePreview theme="dark" />
					</g>
				</>
			)}
		</svg>
	);
}
