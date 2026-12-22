import { ZH } from "./zh";

/** UI language. English is the source language and the fallback. */
export type Language = "en" | "zh-CN";

/** What the user picked. `system` follows the OS language. */
export type LanguagePreference = "system" | Language;

export const LANGUAGE_STORAGE_KEY = "monocode.language";

type Listener = () => void;

const listeners = new Set<Listener>();

function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "zh-CN";
}

function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === "system" || isLanguage(value);
}

export function detectSystemLanguage(): Language {
  if (typeof navigator === "undefined") return "en";
  const tags =
    navigator.languages && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];
  for (const tag of tags) {
    if (typeof tag === "string" && /^zh(?:-|$)/i.test(tag)) return "zh-CN";
  }
  return "en";
}

function loadPreference(): LanguagePreference {
  try {
    const raw = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguagePreference(raw) ? raw : "system";
  } catch {
    return "system";
  }
}

let preference: LanguagePreference = loadPreference();
let systemLanguage: Language = detectSystemLanguage();
let current: Language = preference === "system" ? systemLanguage : preference;

function notify() {
  for (const listener of listeners) listener();
}

function recompute() {
  const next = preference === "system" ? systemLanguage : preference;
  if (next === current) return;
  current = next;
  notify();
}

// The OS language can change while the app is open (macOS does not restart
// apps for it). Only the `system` preference follows the change.
if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    systemLanguage = detectSystemLanguage();
    recompute();
  });
}

export function getLanguage(): Language {
  return current;
}

export function getLanguagePreference(): LanguagePreference {
  return preference;
}

/** The language a preference resolves to, without changing the app. */
export function resolveLanguage(next: LanguagePreference): Language {
  return next === "system" ? systemLanguage : next;
}

export function setLanguagePreference(next: LanguagePreference) {
  if (!isLanguagePreference(next) || next === preference) return;
  preference = next;
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
  } catch {
    // private mode / quota
  }
  const resolved = resolveLanguage(next);
  if (resolved === current) {
    // The preference changed but the visible language did not (for example
    // switching from English to a system that is already English). Still
    // notify so the Settings control and the native menu can follow.
    notify();
    return;
  }
  current = resolved;
  notify();
}

export function subscribeLanguage(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function applyParams(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Translate an English UI string. English is also the key, so a missing
 * Chinese entry degrades to the original copy instead of a key id.
 *
 * `params` fills `{name}` placeholders in either language:
 *   t("{count} sessions", { count: 3 }) -> "3 个会话"
 */
export function translate(
  language: Language,
  key: string,
  params?: Record<string, string | number>,
): string {
  const template = language === "zh-CN" ? (ZH[key] ?? key) : key;
  return applyParams(template, params);
}

export function t(
  key: string,
  params?: Record<string, string | number>,
): string {
  return translate(current, key, params);
}

/** Translate only plain strings; leave React nodes and user content alone. */
export function tNode<T>(value: T): T | string {
  return typeof value === "string" ? t(value) : value;
}
