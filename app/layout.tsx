import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  applicationName: "Oppfolio",
  title: "Oppfolio — Every opportunity. One portfolio.",
  description:
    "Track jobs, internships, scholarships and fellowships in one place. Optional read-only Gmail sync suggests status updates from recruiting email — you approve every change.",
  manifest: "/manifest.webmanifest",
  icons: {
    // SVG-first icon set (text assets, version-control friendly).
    // TODO before store submission: generate the PNG set (favicon.ico,
    // apple-icon.png 180x180 — iOS does not support SVG touch icons —
    // and PWA 192/512/maskable PNGs) from public/logo.svg and restore
    // those entries here. See docs/MOBILE-LAUNCH.md.
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    shortcut: "/icon.svg",
  },
  openGraph: {
    type: "website",
    siteName: "Oppfolio",
    title: "Oppfolio — Every opportunity. One portfolio.",
    description:
      "Track jobs, internships, scholarships and fellowships in one place. Optional read-only Gmail sync suggests status updates from recruiting email — you approve every change.",
    url: "/",
    images: [
      {
        url: "/og-image.svg",
        width: 1200,
        height: 630,
        alt: "Oppfolio logo",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Oppfolio — Every opportunity. One portfolio.",
    description:
      "Track jobs, internships, scholarships and fellowships in one place.",
    images: ["/og-image.svg"],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#faf6f2" },
    { media: "(prefers-color-scheme: dark)", color: "#281532" },
  ],
};

// Apply the saved theme before first paint so there is no light/dark flash.
const themeScript = `(function(){try{var t=localStorage.getItem("oppfolio-theme")||localStorage.getItem("ahq-theme");if(t!=="dark"&&t!=="light"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="light";}})();`;

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Per-request CSP nonce set by middleware.ts.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
