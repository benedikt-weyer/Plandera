import { Geist } from "next/font/google";
import { headers } from "next/headers";
import { ThemeProvider } from "next-themes";
import "./globals.css";
import { SchedulerNavProvider } from "@/contexts/scheduler-nav-context";
import { SettingsInitializer } from "@/components/settings-initializer";
import { LanguageProvider } from "@/utils/context/LanguageContext";
import { AppBootstrap } from "@/components/app-bootstrap";

const geistSans = Geist({
  display: "swap",
  subsets: ["latin"],
});

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // The CSP nonce from proxy.ts; reading it renders every page per request,
  // which Next.js needs to put the nonce on its scripts.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="en" className={geistSans.className} suppressHydrationWarning>
      <head>
        <title>Plandera</title>
        <meta name="description" content="Calendar and to-do list in one app, end-to-end encrypted" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="/icon.png" />
      </head>
      <body className="bg-background text-foreground min-h-screen flex flex-col items-center">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
          nonce={nonce}
        >
          <LanguageProvider>
            <SettingsInitializer>
              <SchedulerNavProvider>
                <AppBootstrap>{children}</AppBootstrap>
              </SchedulerNavProvider>
            </SettingsInitializer>
          </LanguageProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
