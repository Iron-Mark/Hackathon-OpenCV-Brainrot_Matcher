import type { Metadata } from "next";
import Script from "next/script";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "brainrot-matcher",
  description:
    "Match a photo or webcam to Italian and Indonesian brainrot characters with OpenCV, a percentage score, and replayable chants.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        {process.env.NODE_ENV === "production" && (process.env.VERCEL_ENV ?? "production") === "production" ? (
          <Script
            src="https://analytics.marksiazon.dev/script.js"
            data-website-id="95237a43-84ac-4158-9624-dd14c8dbac08"
            data-domains="opencv-cloud.vercel.app"
            strategy="afterInteractive"
          />
        ) : null}
      </body>
    </html>
  );
}
