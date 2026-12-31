/**
 * Light or dark. By default the site follows the system setting (a CSS media
 * query in globals.css). Picking one stores it in a cookie, so the server
 * renders <html data-theme="..."> and the first paint is already right, with
 * no script in the page.
 */

export type ThemeChoice = "system" | "light" | "dark";

export const THEME_COOKIE = "theme";

export function parseTheme(value: string | undefined): ThemeChoice {
  return value === "light" || value === "dark" ? value : "system";
}

/** Browser bar colour for each theme (the --bg token). */
export const THEME_COLOR = { light: "#f3f5ef", dark: "#07090c" } as const;
