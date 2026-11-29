import FunctionGolf from "./game";

export default function Home() {
  return (
    <>
      <nav className="border-b border-white/5">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <a
            href="https://derrickstuckey.com"
            className="font-mono text-xs tracking-widest text-white/50 hover:text-white transition-colors"
          >
            by Derrick Stuckey
          </a>
          <span className="font-mono text-xs text-white/30">prototype</span>
        </div>
      </nav>
      <main className="flex-1">
        <FunctionGolf />
      </main>
    </>
  );
}
