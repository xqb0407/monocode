import { useCallback, useSyncExternalStore } from "react";
import {
  getLanguage,
  getLanguagePreference,
  subscribeLanguage,
  translate,
  type Language,
  type LanguagePreference,
} from "./index";

/** Current UI language; re-renders the component when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
}

export function useLanguagePreference(): LanguagePreference {
  return useSyncExternalStore(
    subscribeLanguage,
    getLanguagePreference,
    getLanguagePreference,
  );
}

/**
 * Returns a `t` bound to the current language. Components that render UI copy
 * should call this so a language change re-renders them.
 */
export function useT() {
  const language = useLanguage();
  return useCallback(
    (key: string, params?: Record<string, string | number>) =>
      translate(language, key, params),
    [language],
  );
}
