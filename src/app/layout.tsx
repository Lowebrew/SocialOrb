import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SocialTroll",
  description: "Central management for Facebook, X, Instagram, Bluesky, and Reddit.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
