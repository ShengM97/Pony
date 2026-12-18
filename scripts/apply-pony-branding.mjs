#!/usr/bin/env node
/**
 * Reusable, idempotent UI branding script for Pony.
 * Replaces user-visible "Paseo" brand text inside string literals across Paseo's i18n
 * resource files and UI copy while preserving object keys (`openInPaseo`), package names
 * (`@getpaseo/*`), env vars (`PASEO_*`), and URLs (`paseo.sh`).
 *
 * Re-run after any `git merge upstream/main`:
 *   node scripts/apply-pony-branding.mjs
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const I18N_DIR = path.join(REPO_ROOT, "packages/app/src/i18n/resources");
const EXTRA_UI_FILES = [
  "packages/app/src/screens/settings/host-page.tsx",
  "packages/app/src/screens/workspace/workspace-route-state.ts",
  "plugins/pony/client/projects-tab.tsx",
];

function replaceBrandInStringLiterals(source) {
  let out = "";
  let i = 0;
  let replacements = 0;

  while (i < source.length) {
    const ch = source[i];
    if (ch !== '"' && ch !== "'") {
      out += ch;
      i += 1;
      continue;
    }

    const quote = ch;
    let j = i + 1;
    while (j < source.length) {
      if (source[j] === "\\") {
        j += 2;
        continue;
      }
      if (source[j] === quote) {
        break;
      }
      j += 1;
    }

    const rawLiteral = source.slice(i, j + 1);
    // Skip technical URLs/identifiers if any ever appear inside quotes
    if (/https?:\/\/|@getpaseo|paseo\.sh|openInPaseo|inPaseo/i.test(rawLiteral)) {
      out += rawLiteral;
    } else {
      const updated = rawLiteral.replace(/Paseo/g, () => {
        replacements += 1;
        return "Pony";
      });
      out += updated;
    }
    i = j + 1;
  }

  return { content: out, replacements };
}

function main() {
  const targets = [
    ...readdirSync(I18N_DIR)
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => path.join(I18N_DIR, f)),
    ...EXTRA_UI_FILES.map((rel) => path.join(REPO_ROOT, rel)),
  ];

  let totalReplacements = 0;
  let filesChanged = 0;

  for (const filePath of targets) {
    const original = readFileSync(filePath, "utf8");
    const { content, replacements } = replaceBrandInStringLiterals(original);
    if (replacements > 0 && content !== original) {
      writeFileSync(filePath, content, "utf8");
      totalReplacements += replacements;
      filesChanged += 1;
      console.log(`Updated ${path.relative(REPO_ROOT, filePath)} (${replacements} replacements)`);
    }
  }

  console.log(
    `Done: ${totalReplacements} visible brand replacements across ${filesChanged} files.`,
  );
}

main();
