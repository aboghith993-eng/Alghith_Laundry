import type { NextConfig } from "next";

// التصدير الثابت (Static export) هو أساس تطبيق الجوال:
// يُبنى الموقع كاملًا إلى ملفات HTML/JS/CSS داخل مجلد "dist" ثم يُحزم داخل APK عبر Capacitor.
// لا يوجد خادم Next.js وقت التشغيل على الهاتف، لذلك كل الصفحات تُبنى مسبقًا.
// وقت التطوير نستخدم مجلدًا منفصلًا (.next-dev) حتى لا يختلط ناتج dev بالبناء الإنتاجي.
const isDevServer =
  process.env.NODE_ENV === "development" ||
  process.argv.includes("dev") ||
  process.env.NEXT_DIST_DIR === "dev";

const nextConfig: NextConfig = {
  output: "export",
  distDir: isDevServer ? ".next-dev" : "dist",
  trailingSlash: false,
  images: { unoptimized: true },
};

export default nextConfig;
