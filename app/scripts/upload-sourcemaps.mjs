#!/usr/bin/env node
/**
 * Uploads the client build's source maps to the private observability bucket (ported from jobcrawls):
 *
 *   s3://<ObservabilityBucketName>/sourcemaps/{release}/<path of the .map under dist/client>
 *
 * The bucket name is the VikeStack-ashtonspina output ObservabilityBucketName (or --bucket /
 * OBSERVABILITY_BUCKET). The public assets bucket never gets the maps (cdk/lib/vike-stack.ts).
 *
 * ErrorProcessorFunction (server/errors/symbolicate.ts) reads them from there to turn minified
 * stack frames back into source. {release} is PUBLIC_ENV__RELEASE or `git rev-parse HEAD`, the same
 * value vite.config.ts bakes into the bundle, so a report's release finds its maps.
 *
 * Dry run by default (lists what would be uploaded). Pass --execute to upload. `npm run deploy:aws`
 * runs it right after `cdk deploy`, because the first deploy creates the bucket.
 *
 *   node ./scripts/upload-sourcemaps.mjs [--execute] [--dir dist/client] [--bucket <name>] [--release <sha>]
 */
import { execSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webAppRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

const execute = process.argv.includes("--execute");
const dir = path.resolve(webAppRoot, arg("dir", "dist/client"));
const region = process.env.AWS_REGION || "eu-central-1";
const stackName = arg("stack", "VikeStack-ashtonspina");

function resolveBucket() {
  const explicit = arg("bucket", process.env.OBSERVABILITY_BUCKET);
  if (explicit) return explicit;
  try {
    return execSync(
      `aws cloudformation describe-stacks --region ${region} --stack-name ${stackName} --query "Stacks[0].Outputs[?OutputKey=='ObservabilityBucketName'].OutputValue" --output text`,
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim().replace(/^None$/, "");
  } catch {
    return "";
  }
}

function resolveRelease() {
  const explicit = arg("release", process.env.PUBLIC_ENV__RELEASE);
  if (explicit) return explicit;
  return execSync("git rev-parse HEAD", { cwd: webAppRoot, encoding: "utf8" }).trim();
}

async function* walk(root) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.name.endsWith(".map")) yield full;
  }
}

const release = resolveRelease();
const bucket = resolveBucket();
if (!bucket) {
  console.error(`No observability bucket yet (stack ${stackName} has no ObservabilityBucketName output). Deploy first, or pass --bucket.`);
  process.exit(2);
}
if (!/^[A-Za-z0-9._-]{1,64}$/.test(release)) {
  console.error(`Release "${release}" is not a safe S3 path segment.`);
  process.exit(1);
}
try {
  await stat(dir);
} catch {
  console.error(`No build output at ${dir}. Run the build first.`);
  process.exit(1);
}

const files = [];
for await (const file of walk(dir)) files.push(file);
const keyOf = (file) => `sourcemaps/${release}/${path.relative(dir, file).split(path.sep).join("/")}`;

console.log(`Release ${release}: ${files.length} source maps under ${path.relative(webAppRoot, dir)}`);
console.log(`Target: s3://${bucket}/sourcemaps/${release}/`);
if (!execute) {
  for (const file of files.slice(0, 10)) console.log(`  would upload ${keyOf(file)}`);
  if (files.length > 10) console.log(`  ... and ${files.length - 10} more`);
  console.log("Dry run. Pass --execute to upload.");
  process.exit(0);
}

const { S3Client, PutObjectCommand } = await import("@aws-sdk/client-s3");
const s3 = new S3Client({ region });
let done = 0;
const queue = [...files];
async function worker() {
  for (let file = queue.shift(); file; file = queue.shift()) {
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: keyOf(file),
        Body: await readFile(file),
        ContentType: "application/json",
        CacheControl: "private, max-age=0",
      }),
    );
    done += 1;
    if (done % 50 === 0 || done === files.length) console.log(`  uploaded ${done}/${files.length}`);
  }
}
await Promise.all(Array.from({ length: 8 }, worker));
console.log(`Done: ${done} source maps uploaded for release ${release}.`);
