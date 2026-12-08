// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, bindThemeToggles, currentTheme, THEME_KEY, toggleTheme } from "../src/lib/theme";

afterEach(() => {
  applyTheme(null);
  localStorage.clear();
});

describe("theme", () => {
  it("toggles from the showing theme and saves it", () => {
    applyTheme("light");
    expect(toggleTheme()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_KEY)).toBe("dark");
    expect(toggleTheme()).toBe("light");
    expect(currentTheme()).toBe("light");
  });

  it("still switches when storage can't save", () => {
    applyTheme("dark");
    expect(toggleTheme({ setItem: () => { throw new Error("full"); } })).toBe("light");
    expect(currentTheme()).toBe("light");
  });

  it("labels every toggle with the theme it switches to, and keeps them in step", () => {
    applyTheme("light");
    document.body.innerHTML = "<button data-theme-toggle></button><button data-theme-toggle></button>";
    const [a, b] = document.querySelectorAll("button");
    bindThemeToggles();
    expect(a!.getAttribute("aria-label")).toBe("Switch to dark mode");
    a!.click();
    expect(currentTheme()).toBe("dark");
    expect(a!.getAttribute("aria-label")).toBe("Switch to light mode");
    expect(b!.getAttribute("aria-label")).toBe("Switch to light mode");
    expect(b!.textContent).toBe("☀");
  });
});
