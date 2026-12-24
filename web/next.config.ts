import type { NextConfig } from "next";

const staticExport = process.env.STATIC_EXPORT === "1";
const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  ...(staticExport ? {
    output: "export" as const,
    ...(process.env.MOBILE_EXPORT === "1" ? { trailingSlash: true } : {}),
  } : {
    async rewrites() {
      return [{ source: "/backend/:path*", destination: `${process.env.BACKEND_INTERNAL_URL || "http://127.0.0.1:8080"}/:path*` }];
    },
  }),
};

export default nextConfig;
