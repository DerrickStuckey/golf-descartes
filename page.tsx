import type { Metadata } from "next";
import Link from "next/link";
import FunctionGolf from "./game";

export const metadata: Metadata = {
  title: "Golf DesCartes | Derrick Stuckey",
  description:
    "A small math puzzle game: tune the variables of two functions so the point (x, y) lands in the hole.",
};

export default function FunctionGolfPage() {
  return (
    <>
      <nav className="border-b border-white/5">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="font-mono text-sm tracking-widest text-white/70 hover:text-white transition-colors">
            DS
          </Link>
          <span className="font-mono text-xs text-white/30">prototype</span>
        </div>
      </nav>
      <main className="flex-1">
        <FunctionGolf />
      </main>
    </>
  );
}
