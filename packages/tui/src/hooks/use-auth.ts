import type { Agent, Organization, Session } from "@yellobook/core";
import { createContext, useContext } from "react";

export type AuthState = {
	session: Session | null;
	org: Organization | null;
	setSession: (session: Session | null) => void;
	setOrg: (org: Organization | null) => void;
	actingAsAgent: Agent | null;
	setActingAsAgent: (agent: Agent | null) => void;
};

const AuthContext = createContext<AuthState | null>(null);

export const AuthProvider = AuthContext.Provider;

export function useAuth(): AuthState {
	const auth = useContext(AuthContext);
	if (!auth) throw new Error("useAuth must be used within an AuthProvider");
	return auth;
}
