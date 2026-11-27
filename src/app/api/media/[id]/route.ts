// Serves an uploaded image. Deliberately PUBLIC (no session): networks such as
// Instagram fetch post images from a URL. Access control is the unguessable
// 128-bit id — treat the link like the post itself.

import { NextResponse } from "next/server";
import { isMediaId, readMediaBytes } from "@/lib/media/store";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isMediaId(id)) return new NextResponse("Not found", { status: 404 });
  try {
    const bytes = await readMediaBytes(id);
    return new NextResponse(bytes, {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
