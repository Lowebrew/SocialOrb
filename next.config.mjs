/** @type {import('next').NextConfig} */
const nextConfig = {
  // Emit a self-contained server bundle for a lean Docker image (Phase 6).
  output: "standalone",
  // Keep server-only packages out of the client bundle.
  serverExternalPackages: ["@prisma/client", "bcryptjs", "@atproto/api", "sharp"],
  experimental: {
    // Posts can carry up to 10 images of up to 20 MB each (MAX_IMAGE_BYTES).
    serverActions: { bodySizeLimit: "210mb" },
  },
};

export default nextConfig;
