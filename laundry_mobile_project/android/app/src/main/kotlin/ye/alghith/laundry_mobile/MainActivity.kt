package ye.alghith.laundry_mobile

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private val smsChannel = "ye.alghith.laundry/sms"
    private val smsPermissionRequest = 1044
    private var permissionResult: MethodChannel.Result? = null

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, smsChannel)
            .setMethodCallHandler { call, result ->
                when (call.method) {
                    "hasPermission" -> result.success(hasSmsPermission())
                    "requestPermission" -> {
                        if (hasSmsPermission()) {
                            result.success(true)
                        } else {
                            permissionResult = result
                            requestPermissions(
                                arrayOf(
                                    Manifest.permission.SEND_SMS,
                                    Manifest.permission.READ_PHONE_STATE
                                ),
                                smsPermissionRequest
                            )
                        }
                    }
                    "send" -> {
                        val phone = call.argument<String>("phone")?.trim().orEmpty()
                        val message = call.argument<String>("message").orEmpty()
                        val simSlot = call.argument<Int>("simSlot") ?: 1
                        when {
                            phone.isEmpty() -> result.error("invalid_phone", "رقم المستلم فارغ", null)
                            message.isEmpty() -> result.error("invalid_message", "نص الرسالة فارغ", null)
                            !hasSmsPermission() -> result.error("permission_denied", "لم يُمنح إذن إرسال الرسائل", null)
                            else -> {
                                val error = sendSms(phone, message, simSlot)
                                if (error == null) result.success(true)
                                else result.error("send_failed", error, null)
                            }
                        }
                    }
                    else -> result.notImplemented()
                }
            }
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == smsPermissionRequest) {
            permissionResult?.success(hasSmsPermission())
            permissionResult = null
        }
    }

    private fun hasSmsPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true
        return checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED &&
            checkSelfPermission(Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED
    }

    /** يختار شريحة الجهاز حسب ترتيب الشرائح الفعّال، ويعود للشريحة الافتراضية عند تعذّر القراءة. */
    private fun sendSms(phone: String, message: String, simSlot: Int): String? {
        val manager = try {
            val subscriptions = SubscriptionManager.from(this).activeSubscriptionInfoList
            if (!subscriptions.isNullOrEmpty() && simSlot in 1..subscriptions.size) {
                SmsManager.getSmsManagerForSubscriptionId(subscriptions[simSlot - 1].subscriptionId)
            } else {
                SmsManager.getDefault()
            }
        } catch (e: Exception) {
            SmsManager.getDefault()
        }
        return try {
            manager.sendTextMessage(phone, null, message, null, null)
            null
        } catch (e: Exception) {
            e.message ?: "تعذر إرسال الرسالة"
        }
    }
}
