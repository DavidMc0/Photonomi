// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, bindThemeToggle, currentTheme, THEME_KEY, toggleTheme } from "../src/lib/theme";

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

  it("labels the button with the theme it switches to", () => {
    applyTheme("light");
    const button = document.createElement("button");
    bindThemeToggle(button);
    expect(button.getAttribute("aria-label")).toBe("Switch to dark mode");
    button.click();
    expect(currentTheme()).toBe("dark");
    expect(button.getAttribute("aria-label")).toBe("Switch to light mode");
  });
});
