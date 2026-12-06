import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Session Voice",
  description: "Talk to Devin hands-free, or talk through long sessions.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="bg-background text-foreground antialiased">{children}</body>
    </html>
  );
}
