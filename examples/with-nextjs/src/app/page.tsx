import { headers } from "next/headers";
import { Suspense } from "react";
import { ChatApp } from "@/components/chat";
import { Spinner } from "@/components/ui/spinner";
import { auth } from "@/lib/auth";
import { ensureExample } from "@/lib/ensure";
import { modelLabel } from "@/lib/model";

export default function Home() {
  return (
    <Suspense
      fallback={
        <main className="mx-auto flex min-h-full w-full max-w-3xl flex-1 items-center justify-center p-4">
          <Spinner />
        </main>
      }
    >
      <SignedInChat />
    </Suspense>
  );
}

async function SignedInChat() {
  await ensureExample();
  const session = await auth.api.getSession({ headers: await headers() });
  return (
    <ChatApp
      key={session?.user.id ?? "guest"}
      initialUser={
        session ? { id: session.user.id, name: session.user.name } : null
      }
      modelLabel={modelLabel()}
    />
  );
}
