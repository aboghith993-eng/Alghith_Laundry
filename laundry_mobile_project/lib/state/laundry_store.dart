import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../config/app_config.dart';
import '../models/laundry_models.dart';
import '../services/laundry_api.dart';
import '../services/sms_service.dart';
import '../utils/format.dart';

/// نتيجة حفظ الطلب: إما نجاح (مع تنبيهات اختيارية) أو رسالة خطأ.
class OrderSaveResult {
  const OrderSaveResult.success({this.message, this.warnings = const <String>[]})
      : ok = true,
        error = null;

  const OrderSaveResult.error(this.error) : ok = false, message = null, warnings = const <String>[];

  final bool ok;
  final String? message;
  final String? error;
  final List<String> warnings;
}

/// حالة التطبيق المشتركة: الجلسة، البيانات المحلية، والمزامنة مع الخادم.
///
/// السلوك: الخادم هو المصدر الموثوق، والبيانات تُخزَّن محلياً كذاكرة مؤقتة
/// للعرض دون اتصال، والطلبات المُنشأة دون اتصال تُرفع تلقائياً عند توفّر الاتصال
/// (بمعرّف `client_uuid` يمنع التكرار).
class LaundryStore extends ChangeNotifier {
  LaundryStore() {
    _init();
  }

  // ---- الاتصال ----
  LaundryApi? _api;
  bool _online = false;
  bool _syncing = false;
  bool _syncInFlight = false;
  String? _lastSyncError;
  String _baseUrl = AppConfig.defaultBaseUrl;
  Timer? _syncTimer;
  Timer? _smsTimer;
  bool _smsFlushing = false;
  int _smsSentCount = 0;
  static const String defaultSmsTemplate =
      'عزيزي {employee}، تم اعتماد طلب الغسيل رقم {reference} بتاريخ {date} '
      'وهو مكتمل وجاهز لاستلامك. شكراً لتعاونكم.';
  final SmsService _sms = const SmsService();

  String get baseUrl => _baseUrl;
  bool get isOnline => _online;
  bool get isSyncing => _syncing;
  String? get lastSyncError => _lastSyncError;

  // ---- الجلسة ----
  AppUser? currentUser;
  String? _token;
  Map<String, dynamic>? _offlineProfile;

  bool get isLoggedIn => currentUser != null;
  String? get token => _token;

  /// آخر حساب سجّل الدخول بنجاح على هذا الجهاز (يبقى بعد تسجيل الخروج).
  AppUser? get offlineUser =>
      _offlineProfile == null ? null : AppUser.fromJson(_offlineProfile!);

  /// هل يمكن الدخول الآن دون إنترنت باستخدام الحساب المحفوظ؟
  bool get canLoginOffline => currentUser == null && _offlineProfile != null;

  /// هل توجد بيانات محفوظة على الجهاز يمكن عرضها دون اتصال؟
  bool get hasOfflineData => employees.isNotEmpty || serviceItems.isNotEmpty || orders.isNotEmpty;

  // ---- البيانات ----
  final List<Employee> employees = <Employee>[];
  final List<ServiceItem> serviceItems = <ServiceItem>[];
  final List<AppUser> users = <AppUser>[];
  final List<LaundryOrder> orders = <LaundryOrder>[];
  final List<PendingOrder> pendingOrders = <PendingOrder>[];
  final List<Company> companies = <Company>[];
  final Map<String, String> settings = <String, String>{};

  bool _restored = false;
  bool get hasRestoredCache => _restored;

  String get currency => settings['currency'] ?? 'ريال يمني';
  String get companyName => settings['company_name'] ?? 'مغسلة الشركة';
  String get smsTemplate => settings['sms_template'] ?? defaultSmsTemplate;
  int get smsSentCount => _smsSentCount;

  bool get hasPendingUploads => pendingOrders.isNotEmpty;

  bool get isSuperAdmin => currentUser?.isSuperAdmin ?? false;

  /// الصلاحيات مشتقة من الدور المسجّل في الخادم.
  bool get canCreateOrder => currentUser?.canCreateOrder ?? false;
  bool get canApprove => currentUser?.canApprove ?? false;
  bool get canManageEmployees => currentUser?.canManageEmployees ?? false;
  bool get canManageSystem => currentUser?.canManageSystem ?? false;

  /// التبويبات المتاحة حسب الدور (نفس قائمة القائم الجانبي في الويب).
  List<AppTab> get availableTabs {
    final tabs = <AppTab>[
      AppTab.dashboard,
      AppTab.orders,
      if (canManageEmployees) AppTab.employees,
      AppTab.reports,
      AppTab.more,
    ];
    return tabs;
  }

  Future<void> _init() async {
    await _restoreSession();
    await _restoreCache();
    await _loadOfflineProfile();
    await _applySeedIfEmpty();
    await _loadBaseUrl();
    _api = LaundryApi(baseUrl: _baseUrl, token: _token);
    if (_token != null && currentUser != null) {
      final healthy = await _api!.checkHealth();
      _online = healthy;
      notifyListeners();
      if (healthy) {
        _startSyncTimer();
        await syncNow();
      }
    }
  }

  // ---- التخزين المحلي ----

  Future<void> _loadBaseUrl() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final saved = prefs.getString(AppConfig.baseUrlPrefsKey);
      if (saved != null && saved.trim().isNotEmpty) _baseUrl = saved.trim();
    } catch (_) {}
  }

  /// يضبط عنوان الخادم (يُحفظ على الجهاز) ويعيد الاتصال.
  Future<void> setBaseUrl(String url) async {
    final normalized = url.trim();
    if (normalized.isEmpty) return;
    _baseUrl = normalized;
    _api = LaundryApi(baseUrl: _baseUrl, token: _token);
    _online = false;
    _lastSyncError = null;
    notifyListeners();
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(AppConfig.baseUrlPrefsKey, _baseUrl);
    } catch (_) {}
    final healthy = await _api!.checkHealth();
    _online = healthy;
    if (healthy) {
      _startSyncTimer();
      await syncNow();
    } else {
      _lastSyncError = 'تعذّر الاتصال بالخادم على العنوان: $_baseUrl';
    }
    notifyListeners();
  }

  Future<void> _restoreSession() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(AppConfig.sessionPrefsKey);
      if (raw == null || raw.isEmpty) return;
      final data = jsonDecode(raw) as Map<String, dynamic>;
      _token = data['token']?.toString();
      final userJson = data['user'];
      if (userJson is Map) {
        currentUser = AppUser.fromJson(userJson.cast<String, dynamic>());
        // ترقية تلقائية: من سجّل الدخول سابقاً يستطيع الدخول دون اتصال لاحقاً.
        _offlineProfile ??= userJson.cast<String, dynamic>();
        await _saveOfflineProfile();
      }
    } catch (_) {}
  }

  Future<void> _persistSession() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      // الجلسة قد تكون بلا رمز (دخول دون اتصال) — نحفظها ليستمر الفتح محلياً.
      if (currentUser == null) {
        await prefs.remove(AppConfig.sessionPrefsKey);
        return;
      }
      await prefs.setString(
        AppConfig.sessionPrefsKey,
        jsonEncode({'token': _token, 'user': currentUser!.toJson()}),
      );
    } catch (_) {}
  }

  Future<void> _loadOfflineProfile() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(AppConfig.offlineProfilePrefsKey);
      if (raw == null || raw.isEmpty) return;
      final data = jsonDecode(raw);
      if (data is Map) _offlineProfile = data.cast<String, dynamic>();
    } catch (_) {}
  }

  Future<void> _saveOfflineProfile() async {
    if (_offlineProfile == null) return;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
        AppConfig.offlineProfilePrefsKey,
        jsonEncode(_offlineProfile),
      );
    } catch (_) {}
  }

  Future<void> _restoreCache() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(AppConfig.cachePrefsKey);
      if (raw == null || raw.isEmpty) return;
      final data = jsonDecode(raw) as Map<String, dynamic>;
      _applySnapshot(data, persist: false);
      _restored = true;
      notifyListeners();
    } catch (_) {}
  }

  /// يحمّل نسخة الكشف المدمجة في التطبيق عند أول تشغيل (قبل أي مزامنة).
  Future<void> _applySeedIfEmpty() async {
    if (employees.isNotEmpty || serviceItems.isNotEmpty) return;
    try {
      final raw = await rootBundle.loadString('assets/seed_roster.json');
      final data = jsonDecode(raw) as Map<String, dynamic>;
      _applySnapshot(data, persist: true, preservePending: true);
      _restored = true;
      notifyListeners();
    } catch (_) {}
  }

  Future<void> _persistCache() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(AppConfig.cachePrefsKey, jsonEncode(_snapshotJson()));
    } catch (_) {}
  }

  Map<String, dynamic> _snapshotJson() => {
        'version': 1,
        'employees': employees.map((e) => e.toJson()).toList(),
        'service_items': serviceItems.map((e) => e.toJson()).toList(),
        'users': users.map((e) => e.toJson()).toList(),
        'orders': orders.map((e) => e.toJson()).toList(),
        'pending_orders': pendingOrders.map((e) => e.toJson()).toList(),
        'settings': settings,
      };

  void _applySnapshot(Map<String, dynamic> data, {bool persist = true, bool preservePending = false}) {
    List<Map<String, dynamic>> listOf(String key) =>
        ((data[key] as List?) ?? const [])
            .map((e) => (e as Map).cast<String, dynamic>())
            .toList();

    employees
      ..clear()
      ..addAll(listOf('employees').map(Employee.fromJson));
    serviceItems
      ..clear()
      ..addAll(listOf('service_items').map(ServiceItem.fromJson));
    users
      ..clear()
      ..addAll(listOf('users').map(AppUser.fromJson));
    final loadedOrders =
        listOf('orders').map(LaundryOrder.fromJson).toList();
    orders
      ..clear()
      ..addAll(loadedOrders);
    if (!preservePending) {
      pendingOrders
        ..clear()
        ..addAll(listOf('pending_orders').map(PendingOrder.fromJson));
    }

    final rawSettings = (data['settings'] as Map?) ?? const {};
    settings
      ..clear()
      ..addAll(rawSettings.map((key, value) => MapEntry(key.toString(), value.toString())));
    if (persist) unawaited(_persistCache());
  }

  // ---- المزامنة ----

  void _startSyncTimer() {
    _syncTimer?.cancel();
    if (isSuperAdmin) return;
    _syncTimer = Timer.periodic(AppConfig.syncInterval, (_) => syncNow());
    // الرسائل المعلّقة تُرسل دورياً من الشريحة دون انتظار المستخدم.
    _smsTimer?.cancel();
    _smsTimer = Timer.periodic(const Duration(seconds: 20), (_) {
      unawaited(flushSmsOutbox());
    });
  }

  /// جلب رسائل الاعتماد المعلّقة وإرسالها من شريحة الجوال، ثم إبلاغ الخادم.
  /// لا يطلب الإذن تلقائياً في الوضع الدوري؛ اطلبه صراحةً من شاشة الإعدادات
  /// أو بعد اعتماد طلب من داخل التطبيق.
  Future<int> flushSmsOutbox({bool requestPermission = false}) async {
    if (_smsFlushing || _api == null || currentUser == null || isSuperAdmin || _token == null) {
      return 0;
    }
    _smsFlushing = true;
    try {
      if (!await _sms.hasPermission()) {
        if (!requestPermission || !await _sms.requestPermission()) return 0;
      }
      final messages = await _api!.fetchSmsOutbox();
      var sent = 0;
      for (final message in messages) {
        final phone = message['phone']?.toString().trim() ?? '';
        final text = message['message']?.toString() ?? '';
        final simSlot = int.tryParse(message['sim_slot']?.toString() ?? '') ?? 1;
        final id = int.tryParse(message['id']?.toString() ?? '');
        if (phone.isEmpty || text.isEmpty || id == null) continue;
        final error = await _sms.send(phone: phone, message: text, simSlot: simSlot);
        try {
          await _api!.reportSmsResult(
            id,
            error == null ? 'sent' : 'failed',
            error: error ?? '',
          );
        } catch (_) {
          // فشل إبلاغ الخادم لا يمنع متابعة باقي الرسائل.
        }
        if (error == null) sent++;
      }
      if (sent > 0) {
        _smsSentCount += sent;
        notifyListeners();
      }
      return sent;
    } on ApiException catch (e) {
      if (e.statusCode == 401) await logout();
      return 0;
    } catch (_) {
      return 0;
    } finally {
      _smsFlushing = false;
    }
  }

  /// مزامنة كاملة: رفع الطلبات المعلّقة ثم جلب اللقطة من الخادم.
  Future<void> syncNow() async {
    if (_syncInFlight || _api == null || currentUser == null || isSuperAdmin) return;
    // جلسة عدم الاتصال بلا رمز: لا نحاول الطلب حتى لا يُرفض بـ 401 ويُخرج المستخدم.
    if (_token == null) {
      _online = false;
      _lastSyncError = 'أنت في وضع عدم الاتصال — سجّل الدخول عبر الإنترنت لتفعيل المزامنة.';
      notifyListeners();
      return;
    }
    _syncInFlight = true;
    _syncing = true;
    notifyListeners();
    try {
      if (!_online) {
        _online = await _api!.checkHealth();
        if (_online) {
          _startSyncTimer();
        } else {
          _lastSyncError = 'تعذّر الاتصال بالخادم';
          return;
        }
      }
      await _flushPendingUploads();
      final data = await _api!.fetchSnapshot();
      _applySnapshot(data, preservePending: true);
      _lastSyncError = null;
      _online = true;
      unawaited(flushSmsOutbox());
    } on ApiException catch (e) {
      if (e.statusCode == 401) {
        await logout();
      } else {
        _lastSyncError = e.message;
        // فشل شبكي (بلا رمز حالة) => نحن دون اتصال فعلياً.
        if (e.statusCode == null) _online = false;
      }
    } catch (e) {
      _lastSyncError = e.toString();
    } finally {
      _syncing = false;
      _syncInFlight = false;
      notifyListeners();
    }
  }

  Future<void> _flushPendingUploads() async {
    if (pendingOrders.isEmpty) return;
    final payload = pendingOrders.map((o) => o.toApiJson()).toList();
    final result = await _api!.syncOrders(payload);
    final results = ((result['results'] as List?) ?? const [])
        .map((e) => (e as Map).cast<String, dynamic>())
        .toList();
    final failed = <PendingOrder>[];
    for (var i = 0; i < pendingOrders.length; i++) {
      final item = i < results.length ? results[i] : const <String, dynamic>{};
      final status = item['status']?.toString();
      if (status == 'created' || status == 'duplicate') continue;
      failed.add(pendingOrders[i]);
    }
    pendingOrders
      ..clear()
      ..addAll(failed);
    if (failed.isEmpty) {
      // الطلبات نجحت — أعد جلب البيانات الكاملة لتظهر الأرقام الحقيقية.
      final data = await _api!.fetchSnapshot();
      _applySnapshot(data, preservePending: true);
    } else {
      await _persistCache();
    }
  }

  // ---- الدخول والخروج ----

  /// تسجيل دخول عبر الخادم. يعيد null عند النجاح أو رسالة خطأ.
  Future<String?> login(String username, String password) async {
    _lastSyncError = null;
    try {
      _api ??= LaundryApi(baseUrl: _baseUrl);
      if (!await _api!.checkHealth()) {
        _online = false;
        _lastSyncError = 'تعذّر الاتصال بالخادم على العنوان: $_baseUrl';
        notifyListeners();
        return _lastSyncError;
      }
      _online = true;
      final result = await _api!.login(username, password);
      _token = result['access_token']?.toString();
      _api!.token = _token;
      final userJson = (result['user'] as Map).cast<String, dynamic>();
      currentUser = AppUser.fromJson(userJson);
      _offlineProfile = userJson;
      await _saveOfflineProfile();
      await _persistSession();
      _startSyncTimer();
      notifyListeners();
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تسجيل الدخول: $e';
    }
  }

  /// دخول دون إنترنت باستخدام آخر حساب سجّل الدخول بنجاح على هذا الجهاز.
  ///
  /// لا يمنح رمز وصول ولا يحاول المزامنة؛ العمليات تُحفظ محلياً فقط حتى
  /// تسجيل الدخول عبر الإنترنت مرة أخرى.
  Future<String?> loginOffline() async {
    final profile = _offlineProfile;
    if (profile == null) {
      return 'لا يوجد حساب محفوظ على هذا الجهاز. يلزم الاتصال بالإنترنت لتسجيل الدخول أول مرة.';
    }
    currentUser = AppUser.fromJson(profile);
    _token = null;
    _api = LaundryApi(baseUrl: _baseUrl);
    _online = false;
    _lastSyncError = 'وضع عدم الاتصال — تُعرض البيانات المحفوظة على الجهاز.';
    await _persistSession();
    notifyListeners();
    return null;
  }

  Future<void> logout() async {
    currentUser = null;
    _token = null;
    _api?.token = null;
    _syncTimer?.cancel();
    _syncTimer = null;
    _smsTimer?.cancel();
    _smsTimer = null;
    _online = false;
    await _persistSession();
    notifyListeners();
  }

  // ---- الطلبات ----

  List<LaundryOrder> ordersFor({
    String from = '',
    String to = '',
    String status = 'all',
    String search = '',
  }) {
    final query = search.trim().toLowerCase();
    return orders.where((order) {
      if (from.isNotEmpty && order.serviceDate.compareTo(from) < 0) return false;
      if (to.isNotEmpty && order.serviceDate.compareTo(to) > 0) return false;
      if (status != 'all' && order.status != status) return false;
      if (query.isNotEmpty) {
        final haystack = '${order.reference} ${order.employeeName} ${order.employeeCode} ${order.personName} ${order.company} ${order.department}'.toLowerCase();
        if (!haystack.contains(query)) return false;
      }
      return true;
    }).toList();
  }

  LaundryOrder? orderById(int id) {
    for (final order in orders) {
      if (order.id == id) return order;
    }
    return null;
  }

  /// إنشاء طلب. يعيد نتيجة نجاح (قد تحمل تنبيهات) أو رسالة خطأ.
  Future<OrderSaveResult> createOrder({
    required int employeeId,
    required String serviceDate,
    required List<PendingOrderLine> lines,
    String personName = '',
    String notes = '',
    int simSlot = 1,
  }) async {
    if (lines.isEmpty) return OrderSaveResult.error('أضف صنفاً واحداً على الأقل للطلب.');
    final employee = employees.where((e) => e.id == employeeId).firstOrNull;
    if (employee == null) {
      return OrderSaveResult.error('اختر موظفاً فعالاً من قاعدة البيانات.');
    }
    if (employee.isGeneral && personName.trim().isEmpty) {
      return OrderSaveResult.error('للسجل العام، اكتب اسم الزائر أو الضيف الفعلي.');
    }
    final uuid = generateClientUuid();
    final body = {
      'client_uuid': uuid,
      'employee_id': employeeId,
      'service_date': serviceDate,
      'person_name': personName.trim(),
      'notes': notes.trim(),
      'sms_sim_slot': simSlot,
      'items': lines.map((l) => {'service_item_id': l.serviceItemId, 'quantity': l.quantity}).toList(),
    };

    if (_online && _api != null) {
      try {
        final result = await _api!.createOrder(body);
        final warnings = ((result['warnings'] as List?) ?? const [])
            .map((e) => e.toString())
            .toList();
        await syncNow();
        return OrderSaveResult.success(warnings: warnings);
      } on ApiException catch (e) {
        // فشل شبكي (بلا رمز حالة) => احفظ الطلب محلياً وارفعه لاحقاً.
        if (e.statusCode == null) {
          _online = false;
          return _enqueuePending(uuid, employeeId, serviceDate, personName, notes, lines, simSlot);
        }
        return OrderSaveResult.error(e.message);
      } catch (e) {
        return OrderSaveResult.error('تعذّر حفظ الطلب: $e');
      }
    }

    // دون اتصال: احتفظ بالطلب محلياً وارفعه لاحقاً.
    return _enqueuePending(uuid, employeeId, serviceDate, personName, notes, lines, simSlot);
  }

  /// حفظ الطلب في الطابور المحلي ليُرفع تلقائياً عند توفّر الاتصال.
  Future<OrderSaveResult> _enqueuePending(
    String uuid,
    int employeeId,
    String serviceDate,
    String personName,
    String notes,
    List<PendingOrderLine> lines,
    int simSlot,
  ) async {
    pendingOrders.add(PendingOrder(
      clientUuid: uuid,
      employeeId: employeeId,
      serviceDate: serviceDate,
      createdAt: DateTime.now().toIso8601String(),
      personName: personName.trim(),
      notes: notes.trim(),
      lines: lines,
      simSlot: simSlot,
    ));
    await _persistCache();
    notifyListeners();
    return OrderSaveResult.success(
      message: 'تم حفظ الطلب على الجهاز وسيُرفع تلقائياً عند توفّر الاتصال.',
    );
  }

  /// تسجيل تسليم القطع النظيفة (يمكن أن يكون جزئياً ويُستكمل لاحقاً).
  Future<String?> deliverOrder(
    int orderId, {
    String receiverKind = 'same_employee',
    String receiverName = '',
    List<Map<String, dynamic>>? pieces,
  }) async {
    try {
      final result = await _api!.deliverOrder(
        orderId,
        receiverKind: receiverKind,
        receiverName: receiverName,
        pieces: pieces,
      );
      // حدّث الكميات المستلمة محلياً فوراً (وإن تعذّرت المزامنة) حتى لا يعيد
      // حوار الاستلام التالي اقتراح كميات سبق استلامها.
      applyDeliveryResult(orderId, result);
      await _persistCache();
      unawaited(syncNow());
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تسجيل التسليم: $e';
    }
  }

  /// تطبيق نتيجة التسليم القادمة من الخادم على الطلب المحلي.
  void applyDeliveryResult(int orderId, Map<String, dynamic> result) {
    final index = orders.indexWhere((order) => order.id == orderId);
    if (index < 0) return;
    final current = orders[index];
    final json = current.toJson();
    final updatedItems = (result['items'] as List?) ?? const <dynamic>[];
    if (updatedItems.isNotEmpty) {
      final byId = <int, Map<String, dynamic>>{};
      for (final raw in updatedItems) {
        if (raw is! Map) continue;
        final map = raw.cast<String, dynamic>();
        final id = int.tryParse('${map['id']}');
        if (id != null) byId[id] = map;
      }
      json['items'] = current.items.map((item) {
        final updated = byId[item.id];
        if (updated == null) return item.toJson();
        return <String, dynamic>{
          ...item.toJson(),
          'received_quantity': updated['received_quantity'],
        };
      }).toList();
    }
    if (result['fulfillment_status'] != null) {
      json['fulfillment_status'] = result['fulfillment_status'];
    }
    orders[index] = LaundryOrder.fromJson(json);
    notifyListeners();
  }

  /// اعتماد أو رفض الطلب.
  Future<String?> confirmOrder(int orderId, String decision, {String reason = ''}) async {
    try {
      await _api!.confirmOrder(orderId, decision, reason: reason);
      await syncNow();
      if (decision == 'approved') {
        unawaited(flushSmsOutbox(requestPermission: true));
      }
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تنفيذ المراجعة: $e';
    }
  }

  /// حذف طلب غير معتمد.
  Future<String?> deleteOrder(int orderId) async {
    try {
      await _api!.deleteOrder(orderId);
      orders.removeWhere((o) => o.id == orderId);
      await _persistCache();
      notifyListeners();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر حذف الطلب: $e';
    }
  }

  // ---- الموظفون ----

  Future<String?> saveEmployee({
    int? id,
    required String employeeCode,
    required String name,
    String company = '',
    String department = '',
    String phone = '',
    String personType = 'company',
    String notes = '',
  }) async {
    final body = {
      'employee_code': employeeCode.trim(),
      'name': name.trim(),
      'company': company.trim(),
      'department': department.trim(),
      'phone': phone.trim(),
      'person_type': personType,
      'notes': notes.trim(),
    };
    try {
      if (id == null) {
        await _api!.createEmployee(body);
      } else {
        await _api!.updateEmployee(id, body);
      }
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر حفظ بيانات الموظف: $e';
    }
  }

  Future<String?> toggleEmployee(int employeeId) async {
    try {
      await _api!.toggleEmployee(employeeId);
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تحديث الحالة: $e';
    }
  }

  // ---- الخدمات والأسعار ----

  Future<String?> saveServiceItem({
    int? id,
    required String code,
    required String name,
    required String unit,
    required double rate,
  }) async {
    final body = {
      'code': code.trim().toUpperCase().replaceAll(' ', '_'),
      'name': name.trim(),
      'unit': unit.trim().isEmpty ? 'قطعة' : unit.trim(),
      'rate': rate,
    };
    try {
      if (id == null) {
        await _api!.createServiceItem(body);
      } else {
        await _api!.updateServiceItem(id, body);
      }
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر حفظ الخدمة: $e';
    }
  }

  Future<String?> toggleServiceItem(int itemId) async {
    try {
      await _api!.toggleServiceItem(itemId);
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تحديث الحالة: $e';
    }
  }

  Future<String?> deleteServiceItem(int itemId) async {
    try {
      await _api!.deleteServiceItem(itemId);
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر حذف الخدمة: $e';
    }
  }

  // ---- المستخدمون ----

  Future<String?> createUser({
    required String username,
    required String fullName,
    required String password,
    required String role,
  }) async {
    try {
      await _api!.createUser({
        'username': username.trim(),
        'full_name': fullName.trim(),
        'password': password,
        'role': role,
      });
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر إنشاء الحساب: $e';
    }
  }

  Future<String?> resetUserPassword(int userId, String password) async {
    try {
      await _api!.resetUserPassword(userId, password);
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تغيير كلمة المرور: $e';
    }
  }

  Future<String?> toggleUser(int userId) async {
    try {
      await _api!.toggleUser(userId);
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تحديث حالة الحساب: $e';
    }
  }

  Future<String?> updateUser({
    required int userId,
    required String username,
    required String fullName,
    required String role,
    String? password,
  }) async {
    try {
      await _api!.updateUser(userId, {
        'username': username.trim(),
        'full_name': fullName.trim(),
        'role': role,
        if (password != null && password.isNotEmpty) 'password': password,
      });
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تحديث بيانات الحساب: $e';
    }
  }

  Future<String?> deleteUser(int userId) async {
    try {
      await _api!.deleteUser(userId);
      await syncNow();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر حذف الحساب: $e';
    }
  }

  // ---- البحث عن الموظف برقمه ----

  /// يحوّل الأرقام العربية/الفارسية إلى أرقام لاتينية (لأن لوحة المفاتيح العربية تُدخل ٠١٢).
  static String normalizeDigits(String value) {
    const arabic = '٠١٢٣٤٥٦٧٨٩';
    const persian = '۰۱۲۳۴۵۶۷۸۹';
    final buffer = StringBuffer();
    for (final rune in value.runes) {
      final ch = String.fromCharCode(rune);
      final arabicIndex = arabic.indexOf(ch);
      if (arabicIndex >= 0) {
        buffer.write(arabicIndex);
        continue;
      }
      final persianIndex = persian.indexOf(ch);
      if (persianIndex >= 0) {
        buffer.write(persianIndex);
        continue;
      }
      buffer.write(ch);
    }
    return buffer.toString();
  }

  static String normalizeEmployeeCode(String value) =>
      normalizeDigits(value).trim().toUpperCase().replaceAll(RegExp(r'[\s\-]+'), '');

  /// اقتراحات لأرقام أو أسماء قريبة من الإدخال (للمساعدة عند الخطأ).
  List<Employee> suggestEmployees(String query, {int limit = 5}) {
    final raw = normalizeDigits(query).trim().toUpperCase();
    if (raw.isEmpty) return const <Employee>[];
    final normalized = normalizeEmployeeCode(raw);
    final matches = <MapEntry<int, Employee>>[];
    for (final employee in employees) {
      final code = normalizeEmployeeCode(employee.employeeCode);
      final name = employee.name.toUpperCase();
      var score = 9;
      if (code == normalized) {
        score = 0;
      } else if (name.contains(raw) && raw.length >= 2) {
        score = 1;
      } else if (normalized.isNotEmpty && code.startsWith(normalized)) {
        score = 2;
      } else if (normalized.isNotEmpty && code.contains(normalized)) {
        score = 3;
      }
      if (score < 9) matches.add(MapEntry(score, employee));
    }
    matches.sort((a, b) {
      final byScore = a.key.compareTo(b.key);
      if (byScore != 0) return byScore;
      return a.value.employeeCode.compareTo(b.value.employeeCode);
    });
    return matches.take(limit).map((entry) => entry.value).toList();
  }

  Employee? employeeByCode(String code) {
    final normalized = normalizeEmployeeCode(code);
    if (normalized.isEmpty) return null;
    for (final employee in employees) {
      if (normalizeEmployeeCode(employee.employeeCode) == normalized) return employee;
    }
    final numeric = int.tryParse(normalized);
    if (numeric == null) return null;
    Employee? unique;
    for (final employee in employees) {
      if (int.tryParse(normalizeEmployeeCode(employee.employeeCode)) == numeric) {
        if (unique != null) return null;
        unique = employee;
      }
    }
    return unique;
  }

  Employee? generalEmployee() {
    for (final employee in employees) {
      if (employee.isGeneral) return employee;
    }
    return null;
  }

  /// يبحث برقم الموظف محلياً ثم على الخادم (عند توفّر الاتصال).
  Future<Employee?> findEmployeeByCode(String code) async {
    final local = employeeByCode(code);
    if (local != null) return local;
    final normalized = normalizeEmployeeCode(code);
    if (normalized.isEmpty || _api == null) return null;
    try {
      final rows = await _api!.fetchEmployees(search: normalizeDigits(code).trim());
      for (final json in rows) {
        final employee = Employee.fromJson(json);
        if (normalizeEmployeeCode(employee.employeeCode) == normalized) return employee;
      }
    } catch (_) {}
    return null;
  }

  // ---- الإعدادات ----

  Future<String?> saveSettings({
    required String companyName,
    required String currency,
    required String smsTemplate,
  }) async {
    try {
      await _api!.saveSettings(companyName, currency, smsTemplate);
      settings['company_name'] = companyName.trim();
      settings['currency'] = currency.trim();
      settings['sms_template'] = smsTemplate.trim();
      await _persistCache();
      notifyListeners();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر حفظ الإعدادات: $e';
    }
  }

  Future<String?> changePassword(String oldPassword, String newPassword) async {
    try {
      await _api!.changePassword(oldPassword, newPassword);
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تغيير كلمة المرور: $e';
    }
  }

  // ---- تصدير التقارير ----

  /// ينزّل تقرير PDF أو Excel من الخادم بالبايتات (يتطلب اتصالاً).
  Future<Uint8List> exportReport({
    required String format,
    String from = '',
    String to = '',
    String status = 'all',
    String search = '',
    String fulfillment = 'all',
  }) async {
    final api = _api ??= LaundryApi(baseUrl: _baseUrl, token: _token);
    if (isSuperAdmin) {
      throw ApiException('حساب المدير العام لا يصدّر تقارير تشغيل.');
    }
    return api.downloadReport(
      format: format,
      from: from,
      to: to,
      status: status,
      search: search,
      fulfillment: fulfillment,
    );
  }

  // ---- تقرير سكن الموظفين ----

  /// يجلب تقرير غسيل سكن الموظفين للفترة المحددة (يتطلب اتصالاً).
  Future<HousingReport> fetchHousingReport({
    String from = '',
    String to = '',
    bool housingOnly = false,
  }) async {
    final api = _api ??= LaundryApi(baseUrl: _baseUrl, token: _token);
    if (isSuperAdmin) {
      throw ApiException('حساب المدير العام لا يصدّر تقارير تشغيل.');
    }
    return api.fetchHousingReport(from: from, to: to, housingOnly: housingOnly);
  }

  /// ينزّل تقرير سكن الموظفين PDF أو Excel.
  Future<Uint8List> exportHousingReport({
    required String format,
    String from = '',
    String to = '',
    bool housingOnly = false,
  }) async {
    final api = _api ??= LaundryApi(baseUrl: _baseUrl, token: _token);
    if (isSuperAdmin) {
      throw ApiException('حساب المدير العام لا يصدّر تقارير تشغيل.');
    }
    return api.downloadHousingReport(
      format: format,
      from: from,
      to: to,
      housingOnly: housingOnly,
    );
  }

  // ---- الشركات (المدير العام) ----

  Future<String?> refreshCompanies() async {
    try {
      final api = _api ??= LaundryApi(baseUrl: _baseUrl, token: _token);
      final rows = await api.fetchCompanies();
      companies
        ..clear()
        ..addAll(rows.map(Company.fromJson));
      notifyListeners();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تحميل الشركات: $e';
    }
  }

  Future<String?> createCompany({
    required String code,
    required String name,
    String adminUsername = '',
    String adminPassword = '',
    String adminName = '',
  }) async {
    try {
      final api = _api ??= LaundryApi(baseUrl: _baseUrl, token: _token);
      await api.createCompany(
        code: code,
        name: name,
        adminUsername: adminUsername,
        adminPassword: adminPassword,
        adminName: adminName,
      );
      await refreshCompanies();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر إنشاء الشركة: $e';
    }
  }

  Future<String?> toggleCompany(int companyId) async {
    try {
      final api = _api ??= LaundryApi(baseUrl: _baseUrl, token: _token);
      await api.toggleCompany(companyId);
      await refreshCompanies();
      return null;
    } on ApiException catch (e) {
      return e.message;
    } catch (e) {
      return 'تعذّر تحديث حالة الشركة: $e';
    }
  }

  // ---- مؤشرات لوحة المتابعة (محسوبة من البيانات المحلية) ----

  DashboardMetrics get metrics {
    final now = DateTime.now();
    final monthStart = '${now.year}-${now.month.toString().padLeft(2, '0')}';
    final activeEmployees =
        employees.where((e) => e.active && e.personType == 'company').length;
    final pending = orders.where((o) => o.isPending).length;
    final monthApproved = orders
        .where((o) => o.isApproved && o.serviceDate.startsWith(monthStart))
        .length;
    final monthAmount = orders
        .where((o) => o.isApproved && o.serviceDate.startsWith(monthStart))
        .fold<double>(0, (sum, o) => sum + o.subtotal);
    final monthPending = orders
        .where((o) => o.isPending && o.serviceDate.startsWith(monthStart))
        .fold<double>(0, (sum, o) => sum + o.subtotal);
    return DashboardMetrics(
      employees: activeEmployees,
      pending: pending,
      monthApproved: monthApproved,
      monthAmount: monthAmount,
      monthPendingAmount: monthPending,
    );
  }

  List<LaundryOrder> get latestOrders => orders.take(8).toList();

  @override
  void dispose() {
    _syncTimer?.cancel();
    _smsTimer?.cancel();
    super.dispose();
  }
}

/// تبويبات الشل الرئيسي.
enum AppTab { dashboard, orders, employees, reports, more }
