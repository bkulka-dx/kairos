import type { Metadata } from "next";
import "benbot/styles.css";
import "notes/styles.css";
import "./globals.css";
import "./interact.css";

export const metadata: Metadata = { title: "Tasks", description: "Personal task manager" };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
