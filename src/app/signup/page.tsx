import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import AuthForm from "@/components/AuthForm";
import ThemeToggle from "@/components/ThemeToggle";

export default async function SignupPage() {
  if (await getSession()) redirect("/");
  return (
    <main className="flex min-h-[100dvh] items-center justify-center px-5 py-10">
      <AuthForm mode="signup" />
      <ThemeToggle className="fixed right-[calc(env(safe-area-inset-right)+1rem)] top-[calc(env(safe-area-inset-top)+1rem)]" />
    </main>
  );
}
