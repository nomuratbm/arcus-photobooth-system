import Link from "next/link";
import { HolidayDecor } from "@/components/holiday-decor";
import { OrgHeader } from "@/components/org-header";

export default function HomePage() {
  return (
    <>
      <HolidayDecor />
      <OrgHeader />
      <main className="relative z-10 grid min-h-dvh place-items-center px-6 py-28">
        <Link
          href="/print"
          className="absolute top-24 right-6 text-sm text-paper/70 underline-offset-4 hover:underline"
        >
          Staff
        </Link>
        <div className="flex flex-col items-center gap-10 text-center">
          <div className="space-y-4">
            <h1 className="font-display text-7xl leading-[0.95] sm:text-8xl">Naughty or Nice</h1>
            <p className="text-xl tracking-[0.3em] text-paper/80 uppercase">ARCUS Photobooth</p>
          </div>
          <div className="flex items-start gap-8">
            <div className="tag-wrap -rotate-6">
              <div className="tag bg-naughty font-display text-4xl">Naughty</div>
            </div>
            <div className="tag-wrap rotate-6">
              <div className="tag bg-nice font-display text-4xl">Nice</div>
            </div>
          </div>
          <p className="max-w-md text-lg text-paper/80">
            Smile for the camera and see which list Santa puts you on.
          </p>
          <Link href="/frame" className="btn-gold">
            Start
          </Link>
        </div>
      </main>
    </>
  );
}