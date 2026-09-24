# Yello public site

The homepage and public Terms and Privacy pages live here. This is a separate Vite
bundle from the signed-in app in `packages/web`. In production the API server
serves the site at `/`, `/legal/terms`, and `/legal/privacy`, and serves the app
at its account and dashboard routes. The two builds use distinct asset prefixes.

Run `bun run --cwd packages/site dev` for the public site, or use the root
Portless stack at `site.yello.dev.localhost`. The site dev server proxies `/api`
to the API server. On Portless, sign-in and sign-up links open the web app's
development host. On a standalone localhost server, links use `https://yello.sh`
unless `VITE_APP_ORIGIN` and `VITE_DOCS_ORIGIN` are set to local origins.
Production builds use `bun run --cwd packages/site build`.

The legal pages fetch the current versioned document from `/api/legal/documents/*`.
The app retains `/legal/accept` and the acceptance flow. The server owns the
policy text and publication status, so public display and acceptance share the
same version. The legal pages show a retry state if that API is unavailable.

`src/styles.css`, `src/landing-page.tsx`, and the landing components own the
public presentation. The homepage social image is `public/social/home.png`; its
editable source is `artwork/home-social.svg`.
