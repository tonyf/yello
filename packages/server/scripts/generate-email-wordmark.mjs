// Render the actual web Wordmark, including its custom SVG paths, at 3x resolution.
// Install the optional renderer outside the repo:
// npm install --prefix /tmp/yello-brand-tools playwright-core
// PLAYWRIGHT_MODULE=/tmp/yello-brand-tools/node_modules/playwright-core/index.mjs bun packages/server/scripts/generate-email-wordmark.mjs
// Set CHROME_PATH if Chrome is installed somewhere else. Regenerate after brand changes.
import { readFile, writeFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Wordmark } from "../../web/src/components/wordmark.tsx";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright-core");

const browser = await chromium.launch({
	executablePath: process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	headless: true,
});

try {
	const page = await browser.newPage({ deviceScaleFactor: 3 });
	const css = await readFile(new URL("../../web/src/styles.css", import.meta.url), "utf8");
	const wordmarkStyles = css.match(/\.yello-wordmark[^{}]*\{[^}]*\}/g).join("\n");
	const images = [];

	for (const [theme, foreground] of [
		["light", "#24221e"],
		["dark", "#f0eee8"],
	]) {
		await page.setContent(`<style>${wordmarkStyles}
html { font-size: 16px; } body { margin: 0; }
.yello-wordmark { --wordmark-foreground: ${foreground}; --primary: #f5e000; font-size: 32px; }
</style>${renderToStaticMarkup(createElement(Wordmark))}`);
		const mark = page.locator(".yello-wordmark");
		const bounds = await mark.boundingBox();
		const png = await mark.screenshot({ omitBackground: true });
		images.push({
			theme,
			contentId: `yello-wordmark-${theme}`,
			width: Math.ceil(bounds.width),
			height: Math.ceil(bounds.height),
			base64: png.toString("base64"),
		});
	}

	await writeFile(
		new URL("../src/infra/email/wordmark-images.ts", import.meta.url),
		`// Generated from the web Wordmark. Run scripts/generate-email-wordmark.mjs to refresh.\nexport const wordmarkImages = ${JSON.stringify(images, null, "\t")} as const;\n`,
	);
} finally {
	await browser.close();
}
