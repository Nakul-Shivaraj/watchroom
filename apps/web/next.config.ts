import type { NextConfig } from "next";

const config: NextConfig = {
  // Video files never pass through Vercel; uploads go straight to R2 (part 3)
  poweredByHeader: false,
};

export default config;
