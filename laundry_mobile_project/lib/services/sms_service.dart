import 'package:flutter/services.dart';

/// إرسال رسائل الاعتماد من شريحة الجوال عبر قناة أصلية في MainActivity.
class SmsService {
  const SmsService();

  static const MethodChannel _channel = MethodChannel('ye.alghith.laundry/sms');

  Future<bool> hasPermission() async {
    try {
      return await _channel.invokeMethod<bool>('hasPermission') ?? false;
    } on PlatformException {
      return false;
    }
  }

  /// يطلب إذن SEND_SMS وREAD_PHONE_STATE، ويعيد true عند منحهما.
  Future<bool> requestPermission() async {
    try {
      return await _channel.invokeMethod<bool>('requestPermission') ?? false;
    } on PlatformException {
      return false;
    }
  }

  /// يرسل الرسالة من الشريحة المحدّدة (1-4). يعيد null عند النجاح أو نص الخطأ.
  Future<String?> send({
    required String phone,
    required String message,
    int simSlot = 1,
  }) async {
    try {
      final sent = await _channel.invokeMethod<bool>('send', <String, dynamic>{
        'phone': phone,
        'message': message,
        'simSlot': simSlot < 1 ? 1 : simSlot,
      });
      return sent == true ? null : 'تعذر إرسال الرسالة من الجهاز';
    } on PlatformException catch (error) {
      return error.message ?? 'تعذر إرسال الرسالة من الجهاز';
    }
  }
}
