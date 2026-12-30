/**
 * The build's release id (git SHA) that error reports carry, so the processor finds the right
 * source maps. In the browser vite.config.ts replaces `import.meta.env.PUBLIC_ENV__RELEASE` at build
 * time. The Lambda is bundled by esbuild (cdk/lib/vike-stack.ts), where `import.meta.env` does not
 * exist, so there it comes from the PUBLIC_ENV__RELEASE env var the stack sets. Undefined in dev.
 */
function readRelease(): string | undefined {
  try {
    const fromBuild = import.meta.env.PUBLIC_ENV__RELEASE as string | undefined;
    if (fromBuild) return fromBuild;
  } catch {
    // No import.meta.env (esbuild bundle): fall through to the process env.
  }
  return typeof process !== "undefined" ? process.env?.PUBLIC_ENV__RELEASE || undefined : undefined;
}

export const ERROR_RELEASE: string | undefined = readRelease();
