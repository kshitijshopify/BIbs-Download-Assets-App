/* eslint-env node */
// npm run deploy [-- extra shopify flags]
//
// 1. Runs check-prod.mjs (Render URL live, toml and Render env match).
// 2. Runs `shopify app deploy` with APP_URL set to application_url. Shopify CLI builds
//    the customer account extension with it: that is where the "Download images & files"
//    button links to. Without APP_URL the button is not shown at all, because the CLI
//    sets APP_URL only during `shopify app dev`.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readTomlString } from "./prod-config.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = (command, env = process.env) => spawnSync(command, { cwd: root, stdio: "inherit", shell: true, env });

const check = run(`"${process.execPath}" scripts/check-prod.mjs`);
if (check.status !== 0) process.exit(check.status ?? 1);

const appUrl = new URL(readTomlString(readFileSync(new URL("../shopify.app.toml", import.meta.url), "utf8"), "application_url")).origin;
console.log(`\nDeploying with APP_URL=${appUrl} (the extension's download link).\n`);

const extra = process.argv.slice(2).join(" ");
const deploy = run(`shopify app deploy ${extra}`.trim(), { ...process.env, APP_URL: appUrl });
process.exit(deploy.status ?? 1);
