import { TextAttributes } from "@opentui/core";
import { useEffect } from "react";
import { useApi } from "../hooks/use-api";
import { useAuth } from "../hooks/use-auth";
import { C } from "../theme";

export function SplashScreen({
	onReady,
	onNeedAuth,
}: {
	onReady: () => void;
	onNeedAuth: () => void;
}) {
	const api = useApi();
	const { setSession, setOrg } = useAuth();

	useEffect(() => {
		const timer = setTimeout(async () => {
			if (!api.hasStoredToken) {
				onNeedAuth();
				return;
			}

			try {
				const session = await api.getSession();
				if (session) {
					setSession(session);
					const orgs = await api.listOrganizations();
					const firstOrg = orgs[0];
					if (firstOrg) setOrg(firstOrg);
					onReady();
				} else {
					api.clearSession();
					onNeedAuth();
				}
			} catch {
				api.clearSession();
				onNeedAuth();
			}
		}, 800);

		return () => clearTimeout(timer);
	}, [api, onReady, onNeedAuth, setSession, setOrg]);

	return (
		<box alignItems="center" justifyContent="center" flexGrow={1} flexDirection="column" gap={1}>
			<ascii-font font="tiny" text="Yello" />
			<text fg={C.muted} attributes={TextAttributes.DIM}>
				agent identity platform
			</text>
		</box>
	);
}
