import { execFileSync } from "node:child_process";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// Resolve the API target from Portless so the proxy works on any proxy port
// (sudo :443 or unprivileged :1355). Falls back to the standard URL.
function resolveApiProxyTarget() {
	if (process.env.API_PROXY_TARGET) return process.env.API_PROXY_TARGET;
	try {
		const url = execFileSync("portless", ["get", "api.yello.dev"], {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 3_000,
		}).trim();
		if (url) return url;
	} catch {
		/* portless unavailable; use the default */
	}
	return "https://api.yello.dev.localhost";
}

const apiProxyTarget = resolveApiProxyTarget();

const config = defineConfig({
	plugins: [
		devtools(),
		tsconfigPaths({ projects: ["./tsconfig.json"] }),
		tailwindcss(),
		tanstackRouter({
			target: "react",
			autoCodeSplitting: true,
			routeFileIgnorePattern: "\\.test\\.[tj]sx?$",
		}),
		viteReact(),
	],
	resolve: {
		alias: {
			"@": path.resolve(__dirname, "./src"),
		},
	},
	// The rampart PII worker (src/workers/pii-ner-worker.ts) code-splits, which
	// the default iife worker output can't represent.
	worker: {
		format: "es",
	},
	optimizeDeps: {
		// transformers.js locates its ONNX wasm backend via import.meta.url, which
		// pre-bundling would break.
		exclude: ["@huggingface/transformers"],
	},
	server: {
		host: true,
		proxy: {
			"/api": {
				target: apiProxyTarget,
				changeOrigin: true,
				// Local Portless TLS uses a self-signed CA that Node's proxy won't trust.
				secure: false,
			},
		},
	},
});

export default config;
