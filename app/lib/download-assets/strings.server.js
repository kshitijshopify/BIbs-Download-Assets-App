import { THEME_STRINGS } from "./theme-strings.server.js";

/**
 * Messages for the download page that the theme does not have. Languages missing
 * here fall back to English.
 * [button] is replaced with the translated button label.
 */
const EXTRA_STRINGS = {
  en: {
    expired:
      "This download link has expired. Go back to your order and click “[button]” again.",
    invalid:
      "This download link is not valid. Go back to your order and try again.",
  },
  da: {
    expired:
      "Downloadlinket er udløbet. Gå tilbage til din ordre, og klik på “[button]” igen.",
    invalid: "Downloadlinket er ugyldigt. Gå tilbage til din ordre, og prøv igen.",
  },
};

const DEFAULT_LOCALE = "en";

/** The supported locale closest to a BCP-47 tag: "pt-BR" → "pt-BR", "da-DK" → "da", "xx" → "en". */
export function resolveLocale(tag) {
  const value = String(tag || "").trim();
  if (!value) return DEFAULT_LOCALE;

  const codes = Object.keys(THEME_STRINGS);
  const exact = codes.find((code) => code.toLowerCase() === value.toLowerCase());
  if (exact) return exact;

  const base = value.split(/[-_]/)[0].toLowerCase();
  return codes.find((code) => code.toLowerCase() === base) || DEFAULT_LOCALE;
}

export function getStrings(tag) {
  const locale = resolveLocale(tag);
  const strings = {
    ...THEME_STRINGS[DEFAULT_LOCALE],
    ...EXTRA_STRINGS[DEFAULT_LOCALE],
    ...THEME_STRINGS[locale],
    ...EXTRA_STRINGS[locale],
  };
  strings.expired = strings.expired.replace("[button]", strings.button);
  return { locale, strings };
}
