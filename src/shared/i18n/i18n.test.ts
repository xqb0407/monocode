// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

async function freshI18n() {
  vi.resetModules();
  return import("./index");
}

describe("i18n", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("translates known copy and falls back to English", async () => {
    const { translate } = await freshI18n();
    expect(translate("zh-CN", "Settings")).toBe("设置");
    expect(translate("zh-CN", "New session")).toBe("新建会话");
    expect(translate("zh-CN", "A string with no entry")).toBe(
      "A string with no entry",
    );
    expect(translate("en", "Settings")).toBe("Settings");
  });

  it("fills placeholders in either language", async () => {
    const { translate } = await freshI18n();
    expect(translate("zh-CN", "{count} new replies", { count: 3 })).toBe(
      "3 条新回复",
    );
    expect(translate("en", "{count} new replies", { count: 3 })).toBe(
      "3 new replies",
    );
  });

  it("detects Chinese system languages", async () => {
    const { detectSystemLanguage } = await freshI18n();
    vi.spyOn(navigator, "languages", "get").mockReturnValue([
      "zh-Hans-CN",
      "en-US",
    ]);
    expect(detectSystemLanguage()).toBe("zh-CN");
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-US"]);
    expect(detectSystemLanguage()).toBe("en");
  });

  it("resolves a saved preference and notifies subscribers", async () => {
    localStorage.setItem("monocode.language", "zh-CN");
    const i18n = await freshI18n();
    expect(i18n.getLanguage()).toBe("zh-CN");
    const listener = vi.fn();
    const unsubscribe = i18n.subscribeLanguage(listener);
    i18n.setLanguagePreference("en");
    expect(i18n.getLanguage()).toBe("en");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem("monocode.language")).toBe("en");
    unsubscribe();
  });
});
