import reactCompiler from "@acusti/vite-plugin-react-compiler";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";

export default defineConfig({
  plugins: [
    fumadocsMdx(),
    tailwindcss(),
    reactRouter(),
    // Match the web app’s gradual rollout; MDX and vendor components stay uncompiled.
    reactCompiler({
      include: /\/app\/.*\.tsx$/,
      compiler: { compilationMode: "annotation" },
    }),
  ],
  resolve: {
    tsconfigPaths: true,
  },
  // Prerender requests must use the same loopback address as the preview listener.
  preview: {
    host: "127.0.0.1",
  },
  server: {
    watch: {
      ignored: ["**/build/**", "**/.cache/**", "**/.vale/**"],
    },
  },
});
