import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { SearchBar } from '../components/SearchBar';
import './globals.css';

export const metadata: Metadata = {
  title: 'Axon Explorer',
  description: 'A real-time, developer-first EVM blockchain explorer.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-full">
        <header className="border-b border-neutral-800 bg-neutral-950/80 backdrop-blur">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
            <Link href="/" className="font-mono text-sm font-semibold tracking-tight">
              axon-explorer
            </Link>
            <SearchBar />
            <nav className="flex items-center gap-4 text-sm text-neutral-400">
              <Link href="/about" className="hover:text-neutral-100">
                About
              </Link>
              <Link href="/docs" className="hover:text-neutral-100">
                Docs
              </Link>
              <Link href="/architecture" className="hover:text-neutral-100">
                Architecture
              </Link>
              <Link href="/roadmap" className="hover:text-neutral-100">
                Roadmap
              </Link>
              <Link href="/portal" className="hover:text-neutral-100">
                Portal
              </Link>
              <a
                href="https://github.com/manfioLP/axon-explorer"
                className="hover:text-neutral-100"
                target="_blank"
                rel="noreferrer"
              >
                GitHub
              </a>
            </nav>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
      </body>
    </html>
  );
}
