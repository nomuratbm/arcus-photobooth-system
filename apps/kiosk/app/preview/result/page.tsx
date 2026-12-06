import Link from "next/link";
import { PhotoResult, type Verdict } from "@/components/photo-result";

const DEMO_IMAGE = "/samples/strip-sample.jpg";

function parseVerdict(value: string | string[] | undefined): Verdict {
    const raw = Array.isArray(value) ? value[0] : value;
    return raw === "naughty" ? "naughty" : "nice";
}

/**
 * Dev-only preview of the finished result screen. Use ?verdict=nice or
 * ?verdict=naughty in the URL. Not part of the guest flow.
 */
export default async function PhotoResultPreview({
    searchParams,
}: {
    searchParams: Promise<{ verdict?: string | string[] }>;
}) {
    const params = await searchParams;
    const verdict = parseVerdict(params.verdict);

    return (
        <>
            <PhotoResult url={DEMO_IMAGE} verdict={verdict} />
            <div className="fixed bottom-6 left-6 z-20 flex gap-2 text-sm">
                <Link
                    href="/preview/result?verdict=nice"
                    className="rounded-full bg-nice px-3 py-1.5 text-paper"
                >
                    Nice
                </Link>
                <Link
                    href="/preview/result?verdict=naughty"
                    className="rounded-full bg-naughty px-3 py-1.5 text-paper"
                >
                    Naughty
                </Link>
            </div>
        </>
    );
}