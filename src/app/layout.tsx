import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pk-Note",
  description: "An intelligent academic knowledge base with KaTeX and Markdown support.",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
  openGraph: { title: "Pk-Note", description: "An intelligent academic knowledge base with KaTeX and Markdown support." },
  appleWebApp: { capable: true, title: "Pk-Note", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = {
  themeColor: "#0c0c0e",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body><div id="root">{children}</div></body>
    </html>
  );
}
