// Serves an uploaded image to (a) signed-in members of the workspace that owns it,
// or (b) anyone holding a valid signed, expiring link — how networks such as
// Instagram fetch post images. Everyone else gets a 404, as if it didn't exist.
// (The path stays outside the middleware's login redirect so networks can reach it.)

import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { getSessionUser } from "@/lib/auth/session";
import { isMediaId, readMediaBytes } from "@/lib/media/store";
import { verifyMediaSignature } from "@/lib/media/signed";

const notFound = () => new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

async function memberCanView(id: string): Promise<boolean> {
  const user = await getSessionUser();
  if (!user) return false;
  const asset = await prisma.mediaAsset.findUnique({ where: { id }, select: { workspaceId: true } });
  if (!asset) return false;
  const member = await prisma.workspaceMember.findFirst({ where: { userId: user.id, workspaceId: asset.workspaceId }, select: { id: true } });
  return !!member;
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isMediaId(id)) return notFound();

  const q = new URL(req.url).searchParams;
  const signedFor = verifyMediaSignature(id, q.get("exp"), q.get("sig"));
  let cacheControl: string;
  if (signedFor > 0) {
    cacheControl = `public, max-age=${Math.min(signedFor, 3600)}`;
  } else if (await memberCanView(id)) {
    // Image bytes never change for an id; "private" keeps shared caches out.
    cacheControl = "private, max-age=86400";
  } else {
    return notFound();
  }

  try {
    const bytes = await readMediaBytes(id);
    return new NextResponse(bytes, {
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Length": String(bytes.byteLength),
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return notFound();
  }
}
