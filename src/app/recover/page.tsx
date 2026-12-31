import type { Metadata } from "next";
import RecoverForm from "@/components/RecoverForm";
import ThemeToggle from "@/components/ThemeToggle";

export const metadata: Metadata = {
  title: "Forgot your passphrase",
  robots: { index: false },
};

export default function RecoverPage() {
  return (
    <main className="flex min-h-[100dvh] items-center justify-center px-5 py-10">
      <RecoverForm />
      <ThemeToggle className="fixed right-[calc(env(safe-area-inset-right)+1rem)] top-[calc(env(safe-area-inset-top)+1rem)]" />
    </main>
  );
}
