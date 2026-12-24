import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { AppHeader } from "@/components/app-header";
import { isLiveInferenceEnabled } from "@/lib/live-inference";
import "./globals.css";

const geist = Geist({
  variable: "--font-geist",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "SupportLens", template: "%s | SupportLens" },
  description: "Evaluate customer support conversations against company policy with AI.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} antialiased`}>
      <body className="min-h-dvh">
        <AppHeader demoMode={!isLiveInferenceEnabled()} />
        {children}
      </body>
    </html>
  );
}
