import Link from "next/link";
import { logoutAdmin } from "@/lib/actions";
import { isAdminAuthConfigured, verifyAdminSession } from "@/lib/auth";
import { LoginForm, type LoginErrorKind } from "@/components/login-form";
import { PrintGallery } from "./_components/print-gallery";
import "./print.css";

export const dynamic = "force-dynamic";

function parseLoginError(value: string | undefined): LoginErrorKind {
  if (value === "1") return "invalid";
  if (value === "rate_limit") return "rate_limit";
  if (value === "unconfigured") return "unconfigured";
  return null;
}

export default async function PrintPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const [isAdmin, params] = await Promise.all([verifyAdminSession(), searchParams]);

  if (!isAdmin) {
    return (
      <main className="grid min-h-dvh place-items-center px-6">
        <LoginForm
          error={parseLoginError(params.error)}
          configured={isAdminAuthConfigured()}
        />
      </main>
    );
  }

  const cloudfrontDomain =
    process.env.NEXT_PUBLIC_CLOUDFRONT_DOMAIN?.trim() ||
    process.env.CLOUDFRONT_DOMAIN?.trim() ||
    "";

  return (
    <main className="print-root mx-auto flex min-h-dvh max-w-6xl flex-col gap-6 px-6 py-8">
      <header className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs tracking-[0.2em] text-paper/70 uppercase">ARCUS</p>
          <h1 className="font-display text-4xl">Print Desk</h1>
        </div>
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="text-sm text-paper/80 underline-offset-4 hover:text-paper hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
          >
            Back to kiosk
          </Link>
          <form action={logoutAdmin}>
            <button
              type="submit"
              className="rounded-full border border-paper/30 px-4 py-2 text-sm text-paper hover:border-paper/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
            >
              Log out
            </button>
          </form>
        </div>
      </header>

      <PrintGallery cloudfrontDomain={cloudfrontDomain} />
    </main>
  );
}
