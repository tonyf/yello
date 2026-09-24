import { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import { Toaster } from "sonner";
import { ThemeProvider } from "@/components/ui/theme-provider";
import "@fontsource-variable/archivo/index.css";
import "@fontsource/archivo-black/index.css";
import "@fontsource-variable/geist-mono/index.css";
import "./styles.css";

const root = document.getElementById("app");

if (!root) throw new Error("Missing site root");

const LandingPage = lazy(() => import("@/landing-page").then(({ LandingPage }) => ({ default: LandingPage })));
const LegalPage = lazy(() => import("@/legal-page").then(({ LegalPage }) => ({ default: LegalPage })));

const documentName = /^\/legal\/(terms|privacy)\/?$/.exec(window.location.pathname)?.[1];

ReactDOM.createRoot(root).render(
	<ThemeProvider>
		<Suspense fallback={null}>
			{documentName === "terms" || documentName === "privacy" ? <LegalPage name={documentName} /> : <LandingPage />}
		</Suspense>
		<Toaster />
	</ThemeProvider>,
);
