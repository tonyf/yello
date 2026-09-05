import type { ReactCompilerOptions } from "@vitejs/plugin-react";

// Shared by development, production builds, and tests. Opt components in with
// "use memo" only after checking their behavior with compilation enabled.
export const reactCompilerOptions = {
	compilationMode: "annotation",
	logDiagnostics: true,
} satisfies ReactCompilerOptions;
