import Link from "next/link";
import { loginAdmin } from "@/lib/actions";

export type LoginErrorKind = "invalid" | "rate_limit" | "unconfigured" | null;

function errorMessage(error: LoginErrorKind, configured: boolean): string | null {
  if (!configured || error === "unconfigured") {
    return "Admin access is not configured. Set PHOTOBOOTH_ADMIN_PASSWORD on the server.";
  }
  if (error === "rate_limit") {
    return "Too many failed attempts. Wait 15 minutes before trying again.";
  }
  if (error === "invalid") {
    return "Incorrect passcode.";
  }
  return null;
}

export function LoginForm({
  error,
  configured,
}: {
  error: LoginErrorKind;
  configured: boolean;
}) {
  const message = errorMessage(error, configured);

  return (
    <form action={loginAdmin} className="w-full max-w-sm space-y-5">
      <div>
        <p className="text-xs tracking-[0.2em] text-paper/70 uppercase">ARCUS</p>
        <h1 className="font-display text-4xl">Print Desk</h1>
        <p className="mt-1 text-sm text-paper/75">
          Enter the staff passcode to view and print processed photos.
        </p>
      </div>

      {message !== null ? (
        <p
          role="alert"
          className="rounded-lg border border-amber/40 bg-amber/10 px-3.5 py-2.5 text-sm text-amber"
        >
          {message}
        </p>
      ) : null}

      <label className="block space-y-2 text-sm">
        <span>Passcode</span>
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
          disabled={!configured}
          className="w-full rounded-xl border border-paper/25 bg-black/30 px-4 py-3 text-base text-paper outline-none focus-visible:border-amber focus-visible:ring-2 focus-visible:ring-amber/40 disabled:opacity-50"
        />
      </label>

      <button
        type="submit"
        disabled={!configured}
        className="w-full rounded-full bg-amber px-4 py-3 text-sm font-semibold text-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber disabled:cursor-not-allowed disabled:opacity-40"
      >
        Sign in
      </button>

      <Link
        href="/"
        className="block text-center text-sm text-paper/75 underline-offset-4 hover:text-paper hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber"
      >
        Back to kiosk
      </Link>
    </form>
  );
}
