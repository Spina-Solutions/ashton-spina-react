import tailwindcss from "@tailwindcss/vite";
import { execSync } from "node:child_process";
import react from "@vitejs/plugin-react";
import devServer from "@hono/vite-dev-server";
import { defineConfig } from "vite";
import vike from "vike/plugin";

// The build's release id (git SHA), so an error report finds this build's source maps
// (utils/errors/release.ts, scripts/upload-sourcemaps.mjs). None in development.
function release(): string | undefined {
  if (process.env.PUBLIC_ENV__RELEASE) return process.env.PUBLIC_ENV__RELEASE;
  if (process.env.NODE_ENV === "development") return undefined;
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}
const RELEASE = release();

export default defineConfig({
  define: RELEASE ? { "import.meta.env.PUBLIC_ENV__RELEASE": JSON.stringify(RELEASE) } : {},
  // Prefer IPv4 so `localhost` → 127.0.0.1 still connects (Node may otherwise bind [::1] only).
  server: {
    host: "127.0.0.1",
    port: 3000,
  },
  ssr: {
    // Let Node resolve AWS SDK natively so the worktree's node_modules are found
    external: ["@aws-sdk/client-dynamodb", "@aws-sdk/util-dynamodb"],
  },
  plugins: [
    vike(),
    devServer({
      entry: "hono-entry.ts",

      exclude: [
        /^\/@.+$/,
        /.*\.(ts|tsx|vue)($|\?)/,
        /.*\.(s?css|less)($|\?)/,
        /.*\.(json)($|\?)/,
        /^\/favicon\.ico$/,
        /.*\.(svg|png)($|\?)/,
        /^\/(public|assets|static)\/.+/,
        /^\/node_modules\/.*/,
      ],

      injectClientScript: false,
    }),
    react(),
    tailwindcss(),
  ],
  build: {
    target: "es2022",
    // Maps are written but not linked from the public files; they go to the private bucket
    sourcemap: "hidden",
  },
  publicDir: "public",
});
