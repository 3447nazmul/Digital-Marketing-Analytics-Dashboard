import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Marketing Analytics Dashboard',
  description:
    'Free, local-first marketing analytics: one-screen KPIs, channel views, goals, AI summaries, branded reports, and a client portal.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
