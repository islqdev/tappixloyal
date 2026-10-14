import type { NextConfig } from "next";
const nextConfig: NextConfig = {
  output: "standalone",
  devIndicators: false,
  async rewrites() {
    if (process.env.TAPPIX_DEV_API_PROXY !== "1") return [];
    return [{ source: "/api/v1/:path*", destination: "http://localhost:8080/api/v1/:path*" }];
  },
};
export default nextConfig;
