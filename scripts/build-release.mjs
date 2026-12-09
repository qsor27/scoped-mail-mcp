#!/usr/bin/env node
/**
 * Builds a self-contained release: one bundled JavaScript file (all dependencies
 * inlined, versions from package-lock.json) plus install scripts and docs.
 *
 *   release/scoped-mail-mcp-<version>/
 *     scoped-mail-mcp.mjs   the whole server, runs with plain `node`
 *     install.ps1, setup-user.ps1, config.example.json, docs/
 *     SHA256SUMS
 *   release/scoped-mail-mcp-<version>.zip
 *
 * Client PCs need Node.js only: no npm, no internet at install time.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const name = `scoped-mail-mcp-${pkg.version}`;
const outDir = join(root, "release", name);

rmSync(outDir, { recursive: true, force: true });
rmSync(`${outDir}.zip`, { force: true });
mkdirSync(outDir, { recursive: true });

const result = await build({
  entryPoints: [join(root, "src", "cli.ts")],
  outfile: join(outDir, "scoped-mail-mcp.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  minify: false, // keep it readable: clients/auditors can inspect exactly what runs
  sourcemap: false,
  legalComments: "eof",
  // Some bundled CommonJS packages call require() for Node built-ins.
  banner: { js: 'import { createRequire as __smmCreateRequire } from "node:module"; const require = __smmCreateRequire(import.meta.url);' },
  define: { __SMM_VERSION__: JSON.stringify(pkg.version) },
  logLevel: "warning",
  metafile: true,
});

const bundled = Object.keys(result.metafile.inputs).filter((p) => p.includes("node_modules"));
const packages = [...new Set(bundled.map((p) => p.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean))].sort();

for (const f of ["install.ps1", "setup-user.ps1"]) cpSync(join(root, "scripts", f), join(outDir, f));
cpSync(join(root, "scripts", "rmm"), join(outDir, "rmm"), { recursive: true });
cpSync(join(root, "config.example.json"), join(outDir, "config.example.json"));
cpSync(join(root, "LICENSE"), join(outDir, "LICENSE"));
cpSync(join(root, "docs", "setup"), join(outDir, "docs"), { recursive: true });
// Claude skills: the folders, plus one upload-ready zip per skill (zip holds <name>/SKILL.md).
cpSync(join(root, "skills"), join(outDir, "skills"), { recursive: true });
for (const skill of readdirSync(join(root, "skills"))) {
  const skillZip = join(outDir, "skills", `${skill}.zip`);
  if (process.platform === "win32") execFileSync("tar", ["-a", "-c", "-f", skillZip, "-C", join(root, "skills"), skill]);
  else execFileSync("python3", ["-m", "zipfile", "-c", skillZip, skill], { cwd: join(root, "skills") });
}
writeFileSync(
  join(outDir, "BUNDLED-PACKAGES.txt"),
  packages.map((p) => `${p}@${JSON.parse(readFileSync(join(root, "node_modules", p, "package.json"), "utf8")).version}`).join("\n") + "\n",
);

// Checksums over every file (install.ps1 verifies these before installing).
const files = [];
const walk = (d) => {
  for (const e of readdirSync(d)) {
    const p = join(d, e);
    if (statSync(p).isDirectory()) walk(p);
    else files.push(p);
  }
};
walk(outDir);
const sums = files
  .map((p) => `${createHash("sha256").update(readFileSync(p)).digest("hex")}  ${relative(outDir, p).replaceAll("\\", "/")}`)
  .sort((a, b) => a.slice(66).localeCompare(b.slice(66)))
  .join("\n");
writeFileSync(join(outDir, "SHA256SUMS"), sums + "\n");

// Zip: Windows tar.exe understands -a for .zip; elsewhere use Python's zipfile.
const zip = `${outDir}.zip`;
if (process.platform === "win32") {
  execFileSync("tar", ["-a", "-c", "-f", zip, "-C", join(root, "release"), name]);
} else {
  execFileSync("python3", ["-m", "zipfile", "-c", zip, name], { cwd: join(root, "release") });
}
if (!existsSync(zip)) throw new Error("zip was not created");

const size = (statSync(join(outDir, "scoped-mail-mcp.mjs")).size / 1024).toFixed(0);
console.log(`Built ${relative(root, zip)}`);
console.log(`  scoped-mail-mcp.mjs: ${size} KB, ${packages.length} packages bundled`);
console.log(`  zip SHA-256:        ${createHash("sha256").update(readFileSync(zip)).digest("hex")}`);
console.log(`  SHA256SUMS SHA-256: ${createHash("sha256").update(readFileSync(join(outDir, "SHA256SUMS"))).digest("hex")}`);
