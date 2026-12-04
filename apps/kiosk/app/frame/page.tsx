import Link from "next/link";
import { FramePicker } from "@/components/frame-picker";
import { HolidayDecor } from "@/components/holiday-decor";
import { OrgHeader } from "@/components/org-header";

const exitLink = (
  <Link href="/" className="rounded-full border border-paper/30 px-5 py-2 text-sm">
    Exit
  </Link>
);

export default function FramePage() {
  return (
    <>
      <HolidayDecor />
      <OrgHeader />
      <main className="relative z-10 mx-auto flex min-h-dvh max-w-3xl flex-col gap-10 px-6 pt-28 pb-10">
        <header className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <p className="text-sm tracking-[0.2em] text-paper/70 uppercase">ARCUS Photobooth</p>
            <h1 className="font-display text-5xl leading-tight">Which list will you be on?</h1>
            <p className="text-lg text-paper/80">Your smile decides which frame you get.</p>
          </div>
          {exitLink}
        </header>
        <FramePicker />
      </main>
    </>
  );
}