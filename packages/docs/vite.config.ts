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
  server: {
    watch: {
      ignored: ["**/build/**", "**/.cache/**", "**/.vale/**"],
    },
  },
});
