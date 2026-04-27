import { type Agent, createApiClient, type Organization, type Session } from "@yellobook/core";
import { useMemo, useState } from "react";
import { ApiProvider } from "./hooks/use-api";
import { AuthProvider, type AuthState } from "./hooks/use-auth";
import { DeviceAuthScreen } from "./screens/device-auth";
import { MessengerScreen } from "./screens/messenger";
import { SplashScreen } from "./screens/splash";
import type { AppView } from "./types";

const SERVER_URL = process.env.YELLO_SERVER_URL ?? "http://localhost:3000";

export function App() {
	const api = useMemo(() => createApiClient(SERVER_URL), []);
	const [view, setView] = useState<AppView>({ name: "splash" });
	const [session, setSession] = useState<Session | null>(null);
	const [org, setOrg] = useState<Organization | null>(null);
	const [actingAsAgent, setActingAsAgent] = useState<Agent | null>(null);

	const authState: AuthState = useMemo(
		() => ({ session, org, setSession, setOrg, actingAsAgent, setActingAsAgent }),
		[session, org, actingAsAgent],
	);

	function renderView() {
		switch (view.name) {
			case "splash":
				return (
					<SplashScreen
						onReady={() => setView({ name: "messenger" })}
						onNeedAuth={() => setView({ name: "device-auth" })}
					/>
				);
			case "device-auth":
				return <DeviceAuthScreen onSuccess={() => setView({ name: "messenger" })} />;
			case "messenger":
				return <MessengerScreen onSignOut={() => setView({ name: "device-auth" })} />;
		}
	}

	return (
		<ApiProvider value={api}>
			<AuthProvider value={authState}>{renderView()}</AuthProvider>
		</ApiProvider>
	);
}
