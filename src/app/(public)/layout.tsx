import type { ReactNode } from "react";
import { Logo } from "@/components/brand/logo";

/** Sign-in, activation and invite screens: full white logo on dark (spec §8, §13). */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto w-full max-w-md px-4 pt-10 pb-6">
        <Logo variant="full" width={200} className="mx-auto" />
      </header>
      <main id="main" className="mx-auto w-full max-w-md flex-1 px-4 pb-16">
        {children}
      </main>
    </div>
  );
}
