import { useKeyboard } from "@opentui/react";
import type { Organization } from "@yellobook/core";
import { useEffect, useState } from "react";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { C } from "../theme";

export function OrgSwitcherOverlay({ onSwitched, onClose }: { onSwitched: () => void; onClose: () => void }) {
	const api = useApi();
	const auth = useAuth();
	const [orgs, setOrgs] = useState<Organization[]>([]);
	const [loading, setLoading] = useState(true);

	useEffect(() => {
		api.listOrganizations()
			.then((result) => {
				setOrgs(result);
				setLoading(false);
			})
			.catch(() => setLoading(false));
	}, [api]);

	useKeyboard((key) => {
		if (key.name === "escape") onClose();
	});

	if (loading) {
		return (
			<box
				position="absolute"
				top={0}
				left={0}
				width="100%"
				height="100%"
				alignItems="center"
				justifyContent="center"
			>
				<box
					borderStyle="rounded"
					borderColor={C.border}
					backgroundColor={C.surface}
					width={50}
					flexDirection="column"
					padding={1}
					title=" Switch Org "
				>
					<text fg={C.muted}>Loading organizations...</text>
				</box>
			</box>
		);
	}

	if (orgs.length === 0) {
		return (
			<box
				position="absolute"
				top={0}
				left={0}
				width="100%"
				height="100%"
				alignItems="center"
				justifyContent="center"
			>
				<box
					borderStyle="rounded"
					borderColor={C.border}
					backgroundColor={C.surface}
					width={50}
					flexDirection="column"
					padding={1}
					gap={1}
					title=" Switch Org "
				>
					<text fg={C.muted}>No organizations found</text>
					<text fg={C.dim}>esc close</text>
				</box>
			</box>
		);
	}

	const options = orgs.map((o) => ({
		name: `${o.id === auth.org?.id ? "● " : "  "}${o.name}`,
		description: o.slug ? `/organizations/${o.slug}` : "",
		value: o.id,
	}));

	return (
		<box position="absolute" top={0} left={0} width="100%" height="100%" alignItems="center" justifyContent="center">
			<box
				borderStyle="rounded"
				borderColor={C.accent}
				backgroundColor={C.surface}
				width={50}
				flexDirection="column"
				padding={1}
				gap={1}
				title=" Switch Org "
			>
				<select
					id="org-switcher-overlay-select"
					focused
					width={44}
					height={Math.min(orgs.length * 2 + 2, 14)}
					options={options}
					backgroundColor={C.surface}
					focusedBackgroundColor={C.surfaceHi}
					selectedBackgroundColor={C.surfaceHi}
					selectedTextColor={C.brand}
					textColor={C.text}
					descriptionColor={C.dim}
					selectedDescriptionColor={C.muted}
					showDescription
					wrapSelection
					onSelect={(_idx, opt) => {
						if (!opt) return;
						const selected = orgs.find((o) => o.id === opt.value);
						if (selected) {
							auth.setOrg(selected);
							onSwitched();
						}
					}}
				/>
				<text fg={C.dim}>enter select · esc cancel</text>
			</box>
		</box>
	);
}
