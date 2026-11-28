import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const font = Plus_Jakarta_Sans({ subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: "InstaAutoDM",
  description: "Envoie automatiquement en DM les liens promis aux personnes qui commentent sur Instagram",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="fr" className={font.className}>
      <body>{children}</body>
    </html>
  );
}
