import { execFileSync } from "node:child_process";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

function apiTarget() {
	if (process.env.API_PROXY_TARGET) return process.env.API_PROXY_TARGET;

	try {
		return execFileSync("portless", ["get", "api.yello.dev"], { encoding: "utf8", timeout: 3000 }).trim();
	} catch {
		return "https://api.yello.dev.localhost";
	}
}

export default defineConfig({
	plugins: [tsconfigPaths({ projects: ["./tsconfig.json"] }), tailwindcss(), viteReact()],
	build: { target: ["chrome107", "edge107", "firefox104", "safari16"], assetsDir: "site-assets" },
	resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
	server: { host: true, proxy: { "/api": { target: apiTarget(), changeOrigin: true, secure: false } } },
});
