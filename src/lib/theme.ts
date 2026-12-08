/**
 * Light/dark choice for the album page. With no saved choice the page follows
 * the system setting; the toggle saves the opposite of what's showing.
 * Kept in localStorage, so it applies to every album opened in this browser;
 * a/index.html applies it before the page paints.
 */

export type Theme = "light" | "dark";

export const THEME_KEY = "photonomi.theme";

export function systemTheme(): Theme {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** The theme showing now: the saved choice, or the system's. */
export function currentTheme(): Theme {
  const set = document.documentElement.dataset.theme;
  return set === "light" || set === "dark" ? set : systemTheme();
}

export function applyTheme(theme: Theme | null): void {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}

/** Switch to the other theme and remember it. */
export function toggleTheme(storage: Pick<Storage, "setItem"> = localStorage): Theme {
  const next: Theme = currentTheme() === "dark" ? "light" : "dark";
  applyTheme(next);
  try {
    storage.setItem(THEME_KEY, next);
  } catch {
    // Can't save: the switch still applies to this visit.
  }
  return next;
}

/** Fired on window when the theme changes, so every toggle on the page relabels. */
const CHANGED = "photonomi:theme";

/** Wire every [data-theme-toggle] button on the page: each icon shows the theme it switches to. */
export function bindThemeToggles(root: ParentNode = document): void {
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-theme-toggle]")];
  const label = (): void => {
    const other = currentTheme() === "dark" ? "light" : "dark";
    for (const button of buttons) {
      button.textContent = other === "dark" ? "☾" : "☀";
      button.setAttribute("aria-label", `Switch to ${other} mode`);
      button.title = `Switch to ${other} mode`;
    }
  };
  label();
  for (const button of buttons) {
    button.addEventListener("click", () => {
      toggleTheme();
      window.dispatchEvent(new Event(CHANGED));
    });
  }
  window.addEventListener(CHANGED, label);
  // Follow a system change while no choice is saved.
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", label);
}
