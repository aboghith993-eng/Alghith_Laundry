package com.ycs.laundry;

import android.Manifest;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.ContactsContract;
import android.telephony.SmsManager;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.core.content.FileProvider;

import com.getcapacitor.BridgeActivity;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * تطبيق مغسلة الشركة — جسر التصدير والإرسال الأصلي.
 *
 * تُتاح للواجهة (JavaScript) دوال عبر الكائن window.LaundryApp:
 * 1) الطباعة/PDF: printHtml(name, html) عبر نظام الطباعة (PrintManager).
 * 2) حفظ ملفات: openFile(name, mime, base64) يكتب في cacheDir ثم يفتح الملف
 *    أو يشاركه عبر FileProvider.
 * 3) مشاركة نص: shareText(subject, text).
 * 4) الرسائل النصية: listSmsSubscriptions() لقائمة الشرائح الفعلية،
 *    sendSms(phone, message, subscriptionId, requestId) ويصل الرد الفعلي
 *    من الشبكة عبر window.LaundrySmsCallback(requestId, error).
 * 5) جهات الاتصال: pickContact(requestId) لاختيار رقم هاتف من دفتر الهاتف بعد
 *    طلب صلاحية READ_CONTACTS، والنتيجة عبر window.LaundryContactsCallback(requestId, json).
 */
public class MainActivity extends BridgeActivity {
    private static final int SMS_PERMISSION_REQUEST = 1044;
    private static final int CONTACTS_PERMISSION_REQUEST = 1045;
    private static final int CONTACT_PICK_REQUEST = 1046;
    private static final String SMS_SENT_ACTION = "com.ycs.laundry.SMS_SENT";
    // شبكات CDMA قد تؤخر الجزء الثاني من الرسالة العربية الطويلة نحو دقيقتين أو أكثر،
    // لذلك ننتظر 5 دقائق قبل إعلان انتهاء المهلة (بدلاً من 90 ثانية).
    private static final long SMS_RESULT_TIMEOUT_MS = 300_000L;
    private static final Map<Integer, SmsRequest> SMS_REQUESTS = new ConcurrentHashMap<>();
    private static final AtomicInteger SMS_SEQ = new AtomicInteger(1000);
    private WebView appWebView;
    private BroadcastReceiver smsReceiver;
    private String pendingContactRequestId;

    private static class SmsRequest {
        String requestId;
        int remaining;
        boolean failed;
        boolean done;
        int[] codes;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView webView = this.bridge.getWebView();
        if (webView != null) {
            this.appWebView = webView;
            webView.requestFocus();
            webView.addJavascriptInterface(new NativeBridge(), "LaundryApp");
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == SMS_PERMISSION_REQUEST) {
            dispatchSmsPermission(hasSmsPermission());
        } else if (requestCode == CONTACTS_PERMISSION_REQUEST) {
            boolean granted = hasContactsPermission();
            dispatchContactsPermission(granted);
            String pending = pendingContactRequestId;
            pendingContactRequestId = null;
            if (pending != null) {
                if (granted) {
                    launchContactPicker(pending);
                } else {
                    dispatchContactsResult(
                        pending, false, null, null, "permission_denied",
                        "لم يُمنح إذن الوصول إلى جهات الاتصال. فعّله من إعدادات التطبيق."
                    );
                }
            }
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != CONTACT_PICK_REQUEST) return;
        final String requestId = pendingContactRequestId;
        pendingContactRequestId = null;
        if (requestId == null) return;
        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            dispatchContactsResult(requestId, false, null, null, "cancelled", "تم إلغاء اختيار جهة الاتصال.");
            return;
        }
        Uri uri = data.getData();
        String phone = "";
        String name = "";
        try (Cursor cursor = getContentResolver().query(
                uri,
                new String[]{
                    ContactsContract.CommonDataKinds.Phone.NUMBER,
                    ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME
                },
                null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                phone = cursor.getString(0) == null ? "" : cursor.getString(0);
                name = cursor.getString(1) == null ? "" : cursor.getString(1);
            }
        } catch (Throwable ignored) {
            // قد يعيد المنتقي رابط جهة اتصال وليس صف رقم — نجرب القراءة بمعرّف جهة الاتصال أدناه.
        }
        if (phone.trim().isEmpty()) {
            String contactId = uri.getLastPathSegment();
            if (contactId != null) {
                try (Cursor cursor = getContentResolver().query(
                        ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                        new String[]{
                            ContactsContract.CommonDataKinds.Phone.NUMBER,
                            ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME
                        },
                        ContactsContract.CommonDataKinds.Phone.CONTACT_ID + "=?",
                        new String[]{contactId},
                        null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        phone = cursor.getString(0) == null ? "" : cursor.getString(0);
                        if (name.isEmpty()) name = cursor.getString(1) == null ? "" : cursor.getString(1);
                    }
                } catch (Throwable ignored) {
                    // لا شيء: نبلّغ الواجهة بالخطأ أدناه.
                }
            }
        }
        if (phone.trim().isEmpty()) {
            dispatchContactsResult(requestId, false, null, null, "empty", "جهة الاتصال المختارة بلا رقم هاتف.");
            return;
        }
        dispatchContactsResult(requestId, true, phone, name, null, null);
    }

    @Override
    public void onDestroy() {
        if (smsReceiver != null) {
            try {
                unregisterReceiver(smsReceiver);
            } catch (Throwable ignored) {
                // لم يكن مسجلاً
            }
            smsReceiver = null;
        }
        super.onDestroy();
    }

    private boolean hasSmsPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED &&
            checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED;
    }

    private void dispatchSmsPermission(boolean granted) {
        if (appWebView == null) return;
        appWebView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('laundry-sms-permission',{detail:{granted:" +
            granted + "}}));", null);
    }

    /** إبلاغ الواجهة بنتيجة الإرسال الفعلية القادمة من الشبكة (أو المهلة). */
    private void dispatchSmsResult(final String requestId, final String error) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (appWebView == null || requestId == null) return;
                String message = error == null ? "null" : JSONObject.quote(error);
                appWebView.evaluateJavascript(
                    "window.LaundrySmsCallback && window.LaundrySmsCallback(" +
                    JSONObject.quote(requestId) + "," + message + ");", null);
            }
        });
    }

    /** مستقبل واحد لنتائج إرسال كل الأجزاء؛ يُسجَّل مرة واحدة فقط. */
    private void ensureSmsReceiver() {
        if (smsReceiver != null) return;
        smsReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                int code = intent.getIntExtra("laundry_sms_req", -1);
                SmsRequest request = SMS_REQUESTS.get(code);
                if (request == null) return;
                synchronized (request) {
                    if (request.done) return;
                    request.remaining -= 1;
                    int resultCode = getResultCode();
                    Log.i("LaundrySms", "part result=" + resultCode + " remaining=" + request.remaining + " req=" + request.requestId);
                    if (resultCode != RESULT_OK) request.failed = true;
                    if (request.remaining <= 0) {
                        request.done = true;
                        releaseSmsRequest(request);
                        dispatchSmsResult(
                            request.requestId,
                            request.failed
                                ? "رفضت الشبكة إرسال الرسالة (رمز " + resultCode + ") — تحقق من الشريحة المختارة ورصيدها."
                                : null
                        );
                    }
                }
            }
        };
        IntentFilter filter = new IntentFilter(SMS_SENT_ACTION);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(smsReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(smsReceiver, filter);
        }
    }

    private PendingIntent sentIntent(int requestCode) {
        Intent intent = new Intent(SMS_SENT_ACTION);
        intent.setPackage(getPackageName());
        intent.putExtra("laundry_sms_req", requestCode);
        int flags = PendingIntent.FLAG_ONE_SHOT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(this, requestCode, intent, flags);
    }

    /** إزالة طلب من الخريطة بعد اكتماله أو انتهاء مهلته حتى لا تتراكم الطلبات القديمة. */
    private void releaseSmsRequest(SmsRequest request) {
        if (request == null || request.codes == null) return;
        for (int code : request.codes) {
            SMS_REQUESTS.remove(code);
        }
    }

    /** يرسل الرسالة من الشريحة المحددة (subscriptionId) ويبلغ الواجهة بالنتيجة فعلياً. */
    private void sendSmsNative(final String phone, final String message, final int subscriptionId, final String requestId) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                SmsRequest request = null;
                try {
                    ensureSmsReceiver();
                    SmsManager manager = subscriptionId > 0
                            ? SmsManager.getSmsManagerForSubscriptionId(subscriptionId)
                            : SmsManager.getDefault();
                    ArrayList<String> parts = manager.divideMessage(message);
                    Log.i("LaundrySms", "sending to=" + phone + " parts=" + parts.size() + " sub=" + subscriptionId);
                    int count = parts.size();
                    if (count < 1) {
                        dispatchSmsResult(requestId, "نص الرسالة فارغ");
                        return;
                    }
                    request = new SmsRequest();
                    request.requestId = requestId;
                    request.remaining = count;
                    request.codes = new int[count];
                    int first = SMS_SEQ.getAndAdd(count);
                    ArrayList<PendingIntent> sentIntents = new ArrayList<>();
                    for (int index = 0; index < count; index++) {
                        int code = first + index;
                        request.codes[index] = code;
                        SMS_REQUESTS.put(code, request);
                        sentIntents.add(sentIntent(code));
                    }
                    manager.sendMultipartTextMessage(phone, null, parts, sentIntents, null);
                    final SmsRequest pending = request;
                    new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                        @Override
                        public void run() {
                            synchronized (pending) {
                                if (pending.done) return;
                                pending.done = true;
                                releaseSmsRequest(pending);
                                dispatchSmsResult(pending.requestId, "لم تصل نتيجة الإرسال من الشبكة خلال المهلة.");
                            }
                        }
                    }, SMS_RESULT_TIMEOUT_MS);
                } catch (Throwable t) {
                    releaseSmsRequest(request);
                    dispatchSmsResult(requestId, t.getMessage() == null ? "تعذر إرسال الرسالة" : t.getMessage());
                }
            }
        });
    }

    /* ------------------------------ جهات الاتصال ------------------------------ */

    private boolean hasContactsPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED;
    }

    private void dispatchContactsPermission(boolean granted) {
        if (appWebView == null) return;
        appWebView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('laundry-contacts-permission',{detail:{granted:" +
            granted + "}}));", null);
    }

    /** إبلاغ الواجهة بنتيجة اختيار جهة الاتصال (نجاح بالرقم والاسم أو خطأ برمز ورسالة). */
    private void dispatchContactsResult(
            final String requestId,
            final boolean ok,
            final String phone,
            final String name,
            final String code,
            final String error) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (appWebView == null || requestId == null) return;
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("ok", ok);
                    if (phone != null) payload.put("phone", phone);
                    if (name != null) payload.put("name", name);
                    if (code != null) payload.put("code", code);
                    if (error != null) payload.put("error", error);
                    appWebView.evaluateJavascript(
                        "window.LaundryContactsCallback && window.LaundryContactsCallback(" +
                        JSONObject.quote(requestId) + "," + JSONObject.quote(payload.toString()) + ");", null);
                } catch (Throwable ignored) {
                    // تجاهل: الواجهة غير جاهزة
                }
            }
        });
    }

    /** فتح منتقي جهات الاتصال في النظام لاختيار رقم هاتف محدد. */
    private void launchContactPicker(final String requestId) {
        try {
            Intent pick = new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI);
            pendingContactRequestId = requestId;
            startActivityForResult(pick, CONTACT_PICK_REQUEST);
        } catch (Throwable t) {
            pendingContactRequestId = null;
            dispatchContactsResult(
                requestId, false, null, null, "unavailable",
                "لا يوجد تطبيق جهات اتصال على الجهاز."
            );
        }
    }

    private class NativeBridge {

        @JavascriptInterface
        public boolean canPrint() {
            return true;
        }

        /** طباعة HTML (PDF عبر نظام الطباعة) في تطبيق الأندرويد. */
        @JavascriptInterface
        public void printHtml(final String jobName, final String html) {
            final String title = (jobName == null || jobName.trim().isEmpty()) ? "تقرير" : jobName.trim();
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        print(title, html == null ? "" : html);
                    } catch (Throwable t) {
                        toast("تعذر الطباعة: " + t.getMessage());
                    }
                }
            });
        }

        /** حفظ ملفات التصدير (Excel/PDF/CSV) وفتحها في تطبيق خارجي. */
        @JavascriptInterface
        public void openFile(final String fileName, final String mime, final String base64) {
            final String name = safeName(fileName);
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        File dir = new File(getCacheDir(), "exports");
                        if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("mkdir failed");
                        File out = new File(dir, name);
                        byte[] data;
                        try {
                            data = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
                        } catch (IllegalArgumentException e) {
                            data = new byte[0];
                        }
                        OutputStream os = new FileOutputStream(out);
                        try {
                            os.write(data);
                        } finally {
                            os.close();
                        }
                        openWithExternalApp(out, mime);
                    } catch (Throwable t) {
                        toast("تعذر حفظ الملف: " + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public void shareText(final String subject, final String text) {
            final String body = text == null ? "" : text;
            final String title = subject == null ? "" : subject;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent send = new Intent(Intent.ACTION_SEND);
                        send.setType("text/plain");
                        send.putExtra(Intent.EXTRA_SUBJECT, title);
                        send.putExtra(Intent.EXTRA_TEXT, body);
                        startActivity(Intent.createChooser(send, title.isEmpty() ? "مشاركة" : title));
                    } catch (Throwable t) {
                        toast("تعذر المشاركة: " + t.getMessage());
                    }
                }
            });
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        startActivity(intent);
                    } catch (Throwable ignored) {
                        // لا شيء: بعض الأجهزة لا تدعم الفتح المباشر
                    }
                }
            });
        }

        @JavascriptInterface
        public boolean hasSmsPermission() {
            return MainActivity.this.hasSmsPermission();
        }

        @JavascriptInterface
        public void requestSmsPermission() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || hasSmsPermission()) {
                        dispatchSmsPermission(true);
                        return;
                    }
                    requestPermissions(new String[]{
                        Manifest.permission.SEND_SMS,
                        Manifest.permission.READ_PHONE_STATE
                    }, SMS_PERMISSION_REQUEST);
                }
            });
        }

        /** الشرائح الفعّالة في الجهاز بصيغة JSON: subscriptionId، simSlotIndex، الاسم، الرقم. */
        @JavascriptInterface
        public String listSmsSubscriptions() {
            JSONArray list = new JSONArray();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    && checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
                return list.toString();
            }
            try {
                List<SubscriptionInfo> infos = SubscriptionManager.from(MainActivity.this).getActiveSubscriptionInfoList();
                if (infos != null) {
                    for (SubscriptionInfo info : infos) {
                        JSONObject item = new JSONObject();
                        item.put("subscriptionId", info.getSubscriptionId());
                        item.put("simSlotIndex", info.getSimSlotIndex());
                        item.put("carrierName", String.valueOf(info.getCarrierName()));
                        item.put("displayName", String.valueOf(info.getDisplayName()));
                        String number = "";
                        try {
                            number = info.getNumber() == null ? "" : info.getNumber();
                        } catch (Throwable ignored) {
                            // بعض الشرائح لا تسمح بقراءة الرقم
                        }
                        item.put("number", number);
                        list.put(item);
                    }
                }
            } catch (Throwable ignored) {
                // قائمة الشرائح غير متاحة — تعود القائمة فارغة
            }
            return list.toString();
        }

        /** إرسال غير متزامن: النتيجة تُبلَّغ عبر window.LaundrySmsCallback. */
        @JavascriptInterface
        public void sendSms(final String phone, final String message, final int subscriptionId, final String requestId) {
            String cleaned = phone == null ? "" : phone.replaceAll("[^0-9+]", "");
            if (cleaned.isEmpty()) {
                dispatchSmsResult(requestId, "رقم المستلم فارغ");
                return;
            }
            if (message == null || message.trim().isEmpty()) {
                dispatchSmsResult(requestId, "نص الرسالة فارغ");
                return;
            }
            if (!hasSmsPermission()) {
                dispatchSmsResult(requestId, "لم يُمنح إذن إرسال الرسائل");
                return;
            }
            sendSmsNative(cleaned, message, subscriptionId, requestId);
        }

        @JavascriptInterface
        public boolean hasContactsPermission() {
            return MainActivity.this.hasContactsPermission();
        }

        @JavascriptInterface
        public void requestContactsPermission() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || hasContactsPermission()) {
                        dispatchContactsPermission(true);
                        return;
                    }
                    requestPermissions(new String[]{
                        Manifest.permission.READ_CONTACTS
                    }, CONTACTS_PERMISSION_REQUEST);
                }
            });
        }

        /**
         * اختيار رقم من جهات الاتصال: يطلب صلاحية READ_CONTACTS عند أول استخدام،
         * ثم يفتح منتقي النظام، وتصل النتيجة عبر window.LaundryContactsCallback.
         */
        @JavascriptInterface
        public void pickContact(final String requestId) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (requestId == null || requestId.trim().isEmpty()) return;
                    if (!hasContactsPermission()) {
                        pendingContactRequestId = requestId;
                        requestPermissions(new String[]{
                            Manifest.permission.READ_CONTACTS
                        }, CONTACTS_PERMISSION_REQUEST);
                        return;
                    }
                    launchContactPicker(requestId);
                }
            });
        }

        @JavascriptInterface
        public void notify(final String message) {
            final String text = message == null ? "" : message;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    toast(text);
                }
            });
        }
    }

    /** عرض HTML في WebView مخفي وطباعته عبر PrintManager. */
    private void print(String jobName, String html) {
        final PrintManager pm = (PrintManager) getSystemService(Context.PRINT_SERVICE);
        if (pm == null) {
            toast("نظام الطباعة غير متاح");
            return;
        }
        ViewGroup root = (ViewGroup) findViewById(android.R.id.content);
        final WebView printer = new WebView(this);
        printer.setLayoutParams(new ViewGroup.LayoutParams(1, 1));
        printer.setVisibility(View.INVISIBLE);
        printer.getSettings().setJavaScriptEnabled(false);
        root.addView(printer);

        printer.setWebViewClient(new WebViewClient() {
            private boolean done = false;

            @Override
            public void onPageFinished(WebView view, String url) {
                if (done) return;
                done = true;
                printer.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            PrintAttributes attrs = new PrintAttributes.Builder()
                                    .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                    .setColorMode(PrintAttributes.COLOR_MODE_COLOR)
                                    .build();
                            pm.print(jobName, printer.createPrintDocumentAdapter(jobName), attrs);
                        } catch (Throwable t) {
                            toast("تعذر طباعة التقرير: " + t.getMessage());
                        }
                        releasePrinter(printer);
                    }
                }, 400);
            }
        });
        printer.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
    }

    private void releasePrinter(WebView printer) {
        try {
            printer.postDelayed(new Runnable() {
                @Override
                public void run() {
                    ViewGroup root = (ViewGroup) findViewById(android.R.id.content);
                    if (root != null) root.removeView(printer);
                    printer.destroy();
                }
            }, 60000);
        } catch (Throwable ignored) {
            // تجاهل: تنظيف لاحق للعرض المخفي
        }
    }

    private void openWithExternalApp(File file, String mime) {
        try {
            Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", file);
            Intent view = new Intent(Intent.ACTION_VIEW);
            view.setDataAndType(uri, (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (view.resolveActivity(getPackageManager()) != null) {
                startActivity(view);
                return;
            }
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/octet-stream");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (send.resolveActivity(getPackageManager()) != null) {
                startActivity(Intent.createChooser(send, "مشاركة الملف"));
                return;
            }
            toast("التقرير محفوظ في: " + file.getAbsolutePath());
        } catch (Throwable t) {
            toast("تعذر فتح الملف: " + t.getMessage());
        }
    }

    private static String safeName(String fileName) {
        String base = (fileName == null || fileName.trim().isEmpty()) ? "report" : fileName.trim();
        base = base.replaceAll("[\\\\/:*?\"<>|]", "_");
        return base.length() > 80 ? base.substring(0, 80) : base;
    }

    private void toast(String message) {
        if (message == null || message.isEmpty()) return;
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }
}
