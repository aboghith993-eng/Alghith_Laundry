import type { Metadata, Viewport } from "next";
import { IBM_Plex_Sans_Arabic } from "next/font/google";
import "./globals.css";
import { AppProvider } from "@/lib/store";
import NativeUpdater from "@/components/NativeUpdater";

// خط عربي حديث مميز يُحمَّل وقت البناء ويُحزم مع التطبيق (لا يحتاج إنترنت على الهاتف).
// كل التطبيق يستخدم نفس الخط، والأرقام تظهر لاتينية موحّدة.
const arabicFont = IBM_Plex_Sans_Arabic({
  subsets: ["arabic", "latin"],
  weight: ["300", "400", "500", "600", "700"],
  display: "swap",
  variable: "--font-app",
});

export const metadata: Metadata = {
  title: "مغسلة الشركة — تطبيق الجوال",
  description: "إدارة طلبات المغسلة والساكنين والأسعار — يعمل دون اتصال مع مزامنة تلقائية",
  applicationName: "Laundry Mobile",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: "#0f8a6d",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ar" dir="rtl" className={arabicFont.variable}>
      <body>
        <NativeUpdater />
        <AppProvider>{children}</AppProvider>
      </body>
    </html>
  );
}
