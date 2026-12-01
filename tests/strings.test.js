/* eslint-env node */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { getStrings, resolveLocale } from "../app/lib/download-assets/strings.server.js";
import { THEME_STRINGS } from "../app/lib/download-assets/theme-strings.server.js";

const KEYS = [
  "button", "intro", "select_all", "files", "no_files", "summary", "download", "preparing",
  "done", "partial", "too_large", "error", "shared_folder", "loading", "expired", "invalid",
];

test("resolveLocale picks the closest supported language", () => {
  assert.equal(resolveLocale("da"), "da");
  assert.equal(resolveLocale("da-DK"), "da");
  assert.equal(resolveLocale("pt-br"), "pt-BR");
  assert.equal(resolveLocale("pt"), "en");
  assert.equal(resolveLocale("xx"), "en");
  assert.equal(resolveLocale(""), "en");
  assert.equal(resolveLocale(null), "en");
});

test("every language has every string the page uses", () => {
  for (const locale of Object.keys(THEME_STRINGS)) {
    const { strings } = getStrings(locale);
    for (const key of KEYS) assert.ok(strings[key], `${locale}.${key}`);
  }
});

test("Danish strings, with the button label in the expired message", () => {
  const { locale, strings } = getStrings("da");
  assert.equal(locale, "da");
  assert.equal(strings.button, "Download billeder og filer");
  assert.match(strings.expired, /Download billeder og filer/);
});

test("the extension has a button label for every language the page has", () => {
  const dir = new URL("../extensions/order-download-assets/locales/", import.meta.url);
  for (const locale of Object.keys(THEME_STRINGS)) {
    const file = locale === "en" ? "en.default.json" : `${locale}.json`;
    const json = JSON.parse(fs.readFileSync(new URL(file, dir), "utf8"));
    assert.equal(json.button, THEME_STRINGS[locale].button, file);
  }
});
