/** @type {import('next').NextConfig} */
const nextConfig = {
  // Emit a self-contained server bundle for a lean Docker image (Phase 6).
  output: "standalone",
  // Keep server-only packages out of the client bundle.
  serverExternalPackages: ["@prisma/client", "bcryptjs", "@atproto/api"],
};

export default nextConfig;
