// Builds the extension and writes a .vsix into ./out-vsix. Publishing is intentionally not part of this.
// Usage: node scripts/package.mjs [--pre-release] [--skip-checks]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync } from "node:fs";

const pre = process.argv.includes("--pre-release");
const skip = process.argv.includes("--skip-checks");
const run = (cmd, args) => { console.log(`\n$ ${cmd} ${args.join(" ")}`); execFileSync(cmd, args, { stdio: "inherit" }); };

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const problems = [];
for (const k of ["name", "publisher", "version", "description", "license", "icon", "repository", "categories", "keywords"]) if (!pkg[k]) problems.push(`package.json: missing "${k}"`);
if (pkg.icon) { try { statSync(pkg.icon); } catch { problems.push(`icon file ${pkg.icon} not found`); } }
if (!/^\d+\.\d+\.\d+$/.test(pkg.version ?? "")) problems.push("version must be x.y.z");
if (!new RegExp(`^## \\[?${pkg.version.replaceAll(".", "\\.")}\\b`, "m").test(readFileSync("CHANGELOG.md", "utf8"))) problems.push(`CHANGELOG.md has no entry for ${pkg.version}`);
if (problems.length) { console.error("Cannot package:\n - " + problems.join("\n - ")); process.exit(1); }

if (!skip) { run("npm", ["run", "lint"]); run("npm", ["run", "typecheck"]); run("npm", ["test"]); }
run("npm", ["run", "build"]);
mkdirSync("out-vsix", { recursive: true });
const file = `out-vsix/${pkg.name}-${pkg.version}${pre ? "-pre" : ""}.vsix`;
run("npx", ["vsce", "package", "--no-dependencies", ...(pre ? ["--pre-release"] : []), "--out", file]);
console.log(`\nWrote ${file} (${Math.round(statSync(file).size / 1024)} KB). Install it with: code --install-extension ${file}`);
