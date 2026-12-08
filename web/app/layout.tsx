import type { Metadata } from "next";
import { ThemeProvider } from "@/lib/theme";
import themeConfig from "@/configs/themeConfig";
import "./globals.css";

export const metadata: Metadata = {
  title: themeConfig.templateName,
  description: "Talk to Devin hands-free, or talk through long sessions.",
};

const themeInit = `(function(){var t=localStorage.getItem("session-voice-theme-mode");var d=t==="dark"||((t==="system"||!t)&&matchMedia("(prefers-color-scheme: dark)").matches);if(d)document.documentElement.classList.add("dark")})()`;

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body className="bg-background text-foreground antialiased">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
