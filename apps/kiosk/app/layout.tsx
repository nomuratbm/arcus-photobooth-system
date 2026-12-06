import type { Metadata, Viewport } from "next";
import { Mountains_of_Christmas, Outfit } from "next/font/google";
import { IdleReset } from "@/components/idle-reset";
import { KioskGuard } from "@/components/kiosk-guard";
import "./globals.css";

const display = Mountains_of_Christmas({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-christmas",
  display: "swap",
});

const body = Outfit({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-outfit",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Naughty or Nice Photobooth",
  description: "Take a photo and find out if you are on the Nice or Naughty list.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>
        <KioskGuard />
        <IdleReset />
        {children}
      </body>
    </html>
  );
}