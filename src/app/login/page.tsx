import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/server";
import { LoginHeader } from "@/components/login/login-header";
import { LoginTabs } from "@/components/login/login-tabs";
import { ensureSeeded } from "@/lib/seed";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  // Bootstrapping is essential even when this is the first rendered route.
  // No account, role, or forced-change directory is queried or exposed here.
  await ensureSeeded();
  const user = await getCurrentUser();
  if (user) redirect("/");

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-950 p-4">
      <div className="pointer-events-none absolute -top-40 right-1/2 h-[28rem] w-[28rem] translate-x-1/2 rounded-full bg-primary/20 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-44 -left-24 h-96 w-96 rounded-full bg-violet-600/15 blur-3xl" />
      <div className="pointer-events-none absolute left-1/4 top-1/3 h-72 w-72 rounded-full bg-indigo-500/10 blur-3xl" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-l from-transparent via-white/20 to-transparent" />
      <div className="animate-fadein relative w-full max-w-md">
        <LoginHeader />
        <LoginTabs />
      </div>
    </div>
  );
}
