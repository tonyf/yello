import type { Session } from "@yellobook/core";
import { createContext, useContext } from "react";

export type AuthState = {
	session: Session | null;
	setSession: (session: Session | null) => void;
};

const AuthContext = createContext<AuthState | null>(null);

export const AuthProvider = AuthContext.Provider;

export function useAuth(): AuthState {
	const auth = useContext(AuthContext);
	if (!auth) throw new Error("useAuth must be used within an AuthProvider");
	return auth;
}
