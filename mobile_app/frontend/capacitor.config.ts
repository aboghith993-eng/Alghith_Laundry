import type { CapacitorConfig } from "@capacitor/cli";

// إعدادات Capacitor — نفس بنية تطبيق رحلات السائقين.
// webDir = "dist" أي ناتج تصدير Next.js الثابت الذي يُحزم داخل APK.
// التطبيق يعمل دون إنترنت لأن كل الصفحات والأصول محزومة محليًا، والبيانات تُخزن في localStorage
// مع طابور مزامنة تلقائي عند عودة الاتصال.
const config: CapacitorConfig = {
  appId: "com.ycs.laundry",
  appName: "مغسلة الشركة",
  webDir: "dist",
  server: {
    androidScheme: "https",
    // يسمح بالاتصال بخوادم LAN الداخلية عبر http عند ضبط عنوان الخادم يدويًا من الإعدادات.
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
  },
  plugins: {
    // OTA: تحديث الواجهة تلقائيًا دون إعادة تثبيت APK.
    // الخادم يقدم الحزمة عبر /api/app/updates مع بصمة sha256 للتحقق.
    CapacitorUpdater: {
      autoUpdate: "onLaunch",
      updateUrl: "https://alghith-laundry.onrender.com/api/app/updates",
      appReadyTimeout: 20000,
      // مهلة HTTP بالثواني (الافتراضي 20 ثانية) — أول طلب بعد إقلاع Render قد يتأخر.
      responseTimeout: 60,
      resetWhenUpdate: true,
      autoDeleteFailed: true,
      autoDeletePrevious: true,
      statsUrl: "",
      channelUrl: "",
    },
  },
};

export default config;
