/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep server-only packages out of the client bundle.
  serverExternalPackages: ["@prisma/client", "bcryptjs", "@atproto/api"],
};

export default nextConfig;
