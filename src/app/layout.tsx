import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import Toasts from "@/components/ui/Toasts";
import { THEME_COLOR, THEME_COOKIE, parseTheme } from "@/lib/theme";
import {
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_TITLE,
  SITE_URL,
  shareMetadata,
} from "@/lib/site";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Icons come from files next to this one (favicon.ico, icon.svg,
// apple-icon.png); the share image is the static public/og.png.
export const metadata: Metadata = {
  metadataBase: SITE_URL,
  title: { default: SITE_TITLE, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  ...shareMetadata({
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    path: "/",
  }),
};

async function themeChoice() {
  return parseTheme((await cookies()).get(THEME_COOKIE)?.value);
}

export async function generateViewport(): Promise<Viewport> {
  const theme = await themeChoice();
  return {
    themeColor:
      theme === "system"
        ? [
            { media: "(prefers-color-scheme: light)", color: THEME_COLOR.light },
            { media: "(prefers-color-scheme: dark)", color: THEME_COLOR.dark },
          ]
        : THEME_COLOR[theme],
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    // Shrink the layout viewport when the on-screen keyboard opens, so a
    // full-height chat keeps its composer above the keyboard.
    interactiveWidget: "resizes-content",
  };
}

/**
 * Reading the theme cookie renders every page per request. The nonce-based
 * Content Security Policy (src/proxy.ts) needs that anyway: a page built
 * ahead of time could not carry the request's nonce.
 */
export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const theme = await themeChoice();
  return (
    <html
      lang="en"
      data-theme={theme === "system" ? undefined : theme}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-[100dvh] flex flex-col">
        {children}
        <Toasts />
      </body>
    </html>
  );
}
