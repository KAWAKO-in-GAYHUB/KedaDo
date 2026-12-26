import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';
import '../core/utils/date_utils.dart';
import 'local_db.dart';

class SyncConfig {
  const SyncConfig({
    required this.serverUrl,
    required this.apiKey,
    required this.lastSyncCursor,
    required this.dayRolloverHour,
  });

  final String serverUrl;
  final String apiKey;

  /// 服务端单调递增同步游标（与本地 dirty 队列彻底解耦）
  final int lastSyncCursor;
  final int dayRolloverHour;

  bool get isConfigured =>
      serverUrl.trim().isNotEmpty && apiKey.trim().isNotEmpty;
}

class SyncResult {
  const SyncResult({
    required this.ok,
    required this.message,
    this.pushedCount = 0,
    this.pulledCount = 0,
    this.hasRemainingDirty = false,
    this.schemaMismatch = false,
  });

  final bool ok;
  final String message;
  final int pushedCount;
  final int pulledCount;
  final bool hasRemainingDirty;
  final bool schemaMismatch;

  bool get hasAnyChange => pushedCount > 0 || pulledCount > 0;
}

class SyncService {
  SyncService() {
    LocalDb.configEpochReader = () => _globalConfigEpoch;
  }

  static const int requiredSyncSchemaVersion = 4;

  static int _globalConfigEpoch = 0;
  static int get globalConfigEpoch => _globalConfigEpoch;

  static const _kServerUrl = 'kedado_server_url';
  static const _kApiKey = 'kedado_api_key';
  static const _kLastSyncCursor = 'kedado_last_sync_cursor_v2';
  static const _kRolloverHour = 'kedado_day_rollover_hour';
  static const _kLastHolidaySyncDay = 'kedado_last_holiday_sync_day';
  static const _kConfigEpoch = 'kedado_sync_config_epoch';

  /// 判断 URL 是否允许明文 HTTP：仅放行本机与严格合法的 RFC1918 私有局域网 IPv4，公网强制 HTTPS 防明文泄露 Bearer 凭据
  static bool isAllowedServerUri(Uri uri) {
    if (uri.scheme == 'https') return true;
    if (uri.scheme != 'http') return false;
    final host = uri.host.toLowerCase();
    if (host == 'localhost' || host == '127.0.0.1' || host == '::1') {
      return true;
    }
    final ipv4 = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$')
        .firstMatch(host);
    if (ipv4 != null) {
      final a = int.tryParse(ipv4.group(1)!) ?? -1;
      final b = int.tryParse(ipv4.group(2)!) ?? -1;
      final c = int.tryParse(ipv4.group(3)!) ?? -1;
      final d = int.tryParse(ipv4.group(4)!) ?? -1;
      if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
        return false;
      }
      if (a == 10) return true;
      if (a == 192 && b == 168) return true;
      if (a == 172 && b >= 16 && b <= 31) return true;
      if (a == 127) return true;
    }
    return false;
  }

  Future<SyncConfig> loadConfig() async {
    final prefs = await SharedPreferences.getInstance();
    return SyncConfig(
      serverUrl: prefs.getString(_kServerUrl) ?? '',
      apiKey: prefs.getString(_kApiKey) ?? '',
      lastSyncCursor: prefs.getInt(_kLastSyncCursor) ?? 0,
      dayRolloverHour: prefs.getInt(_kRolloverHour) ?? 0,
    );
  }

  /// 保存配置；同步递增内存与持久化配置代数（立即作废任何在途旧服务器请求与待提交事务），切换服务器时自动重置游标
  Future<bool> saveConfig({
    required String serverUrl,
    required String apiKey,
    int? dayRolloverHour,
  }) async {
    _globalConfigEpoch++;
    final prefs = await SharedPreferences.getInstance();
    final prevUrl = prefs.getString(_kServerUrl) ?? '';
    final normalized = serverUrl.trim().replaceAll(RegExp(r'/+$'), '');
    final serverChanged = prevUrl.isNotEmpty && prevUrl != normalized;

    final nextEpoch = (prefs.getInt(_kConfigEpoch) ?? 0) + 1;
    await prefs.setInt(_kConfigEpoch, nextEpoch);
    await prefs.setString(_kServerUrl, normalized);
    await prefs.setString(_kApiKey, apiKey.trim());
    if (dayRolloverHour != null) {
      await prefs.setInt(_kRolloverHour, dayRolloverHour.clamp(0, 23));
    }
    if (serverChanged) {
      await prefs.setInt(_kLastSyncCursor, 0);
      await prefs.remove(_kLastHolidaySyncDay);
    }
    return serverChanged;
  }

  Future<void> resetSyncCursor() async {
    _globalConfigEpoch++;
    final prefs = await SharedPreferences.getInstance();
    final nextEpoch = (prefs.getInt(_kConfigEpoch) ?? 0) + 1;
    await prefs.setInt(_kConfigEpoch, nextEpoch);
    await prefs.setInt(_kLastSyncCursor, 0);
    await prefs.remove(_kLastHolidaySyncDay);
  }

  static String? _detectSchemaMismatch(
    Map<String, dynamic> data,
    Map<String, dynamic> changes,
  ) {
    final schemaVer = (data['schemaVersion'] as num?)?.toInt() ?? 0;
    if (schemaVer < requiredSyncSchemaVersion) {
      return '检测到服务端版本过旧（schemaVersion=$schemaVer，当前客户端要求 >= $requiredSyncSchemaVersion），已停止同步以保护本地数据。请先升级同步服务端后再试。';
    }
    final dailyTasks =
        (changes['dailyTasks'] as List<dynamic>?) ?? const <dynamic>[];
    for (final raw in dailyTasks) {
      if (raw is! Map) continue;
      if (!raw.containsKey('repeatType') ||
          !raw.containsKey('repeatWeekdays') ||
          !raw.containsKey('repeatMonthDay')) {
        return '检测到服务端返回的每日清单缺少自定义重复规则字段，与当前客户端不匹配，已停止同步以保护本地数据。请先升级同步服务端后再试。';
      }
    }
    return null;
  }

  Future<bool> _isSameEpoch(int startEpoch, int startMemEpoch, String startUrl) async {
    if (_globalConfigEpoch != startMemEpoch) return false;
    final prefs = await SharedPreferences.getInstance();
    final curEpoch = prefs.getInt(_kConfigEpoch) ?? 0;
    final curUrl = prefs.getString(_kServerUrl) ?? '';
    return curEpoch == startEpoch && curUrl == startUrl;
  }

  Future<SyncResult> testConnection(String serverUrl, String apiKey) async {
    final base = serverUrl.trim().replaceAll(RegExp(r'/+$'), '');
    if (base.isEmpty) {
      return const SyncResult(ok: false, message: '请填写服务端地址');
    }
    final uri = Uri.tryParse(base);
    if (uri == null || !uri.hasScheme || !uri.hasAuthority) {
      return const SyncResult(ok: false, message: '服务端地址格式无效');
    }
    if (!isAllowedServerUri(uri)) {
      return const SyncResult(
        ok: false,
        message: '公网地址请使用 HTTPS（仅局域网/本机允许明文 HTTP）',
      );
    }
    try {
      final healthRes = await http
          .get(Uri.parse('$base/health'))
          .timeout(const Duration(seconds: 8));
      if (healthRes.statusCode != 200) {
        return SyncResult(
          ok: false,
          message: '服务不可达（HTTP ${healthRes.statusCode}）',
        );
      }

      final authRes = await http
          .get(
            Uri.parse('$base/api/v1/dashboard/today'),
            headers: {'Authorization': 'Bearer ${apiKey.trim()}'},
          )
          .timeout(const Duration(seconds: 8));

      if (authRes.statusCode == 401) {
        return const SyncResult(ok: false, message: 'API Key 鉴权失败（401）');
      }
      if (authRes.statusCode != 200) {
        return SyncResult(
          ok: false,
          message: '接口响应异常（HTTP ${authRes.statusCode}）',
        );
      }
      return const SyncResult(ok: true, message: '连接与鉴权测试成功');
    } catch (e) {
      return SyncResult(ok: false, message: '网络错误：$e');
    }
  }

  Future<SyncResult> syncNow(LocalDb db) async {
    final startMemEpoch = _globalConfigEpoch;
    final prefs = await SharedPreferences.getInstance();
    final startEpoch = prefs.getInt(_kConfigEpoch) ?? 0;
    final cfg = await loadConfig();
    if (!cfg.isConfigured) {
      return const SyncResult(
        ok: false,
        message: '未配置云端地址或 API Key，当前仅本地运行',
      );
    }
    final uri = Uri.tryParse(cfg.serverUrl);
    if (uri == null || !isAllowedServerUri(uri)) {
      return const SyncResult(
        ok: false,
        message: '拒绝向公网明文 HTTP 发送密钥，请改为 HTTPS',
      );
    }

    var cursor = cfg.lastSyncCursor;
    var totalPushed = 0;
    var totalPulled = 0;

    try {
      // 分页推送本地脏队列（每页最多 35 条，确保单次请求在 Cloudflare D1 下稳定 <= 6 次 DB 调用）
      const maxPages = 50;
      for (var page = 0; page < maxPages; page++) {
        if (!await _isSameEpoch(startEpoch, startMemEpoch, cfg.serverUrl)) {
          return SyncResult(
            ok: false,
            message: '同步配置已切换，已取消旧服务器同步',
            pushedCount: totalPushed,
            pulledCount: totalPulled,
          );
        }

        final dirtyBatch = await db.collectDirtyChanges(limit: 35);
        final res = await http
            .post(
              Uri.parse('${cfg.serverUrl}/api/v1/sync'),
              headers: {
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ${cfg.apiKey}',
              },
              body: jsonEncode({
                'since': cursor,
                'changes': dirtyBatch.payload,
              }),
            )
            .timeout(const Duration(seconds: 15));

        // 响应返回后再核验配置代数，彻底阻断换服期间旧服务器延迟回包污染新服状态！
        if (!await _isSameEpoch(startEpoch, startMemEpoch, cfg.serverUrl)) {
          return SyncResult(
            ok: false,
            message: '同步配置已切换，已忽略旧服务器延迟回包',
            pushedCount: totalPushed,
            pulledCount: totalPulled,
          );
        }

        if (res.statusCode == 401) {
          return SyncResult(
            ok: false,
            message: '同步失败：API Key 无效',
            pushedCount: totalPushed,
            pulledCount: totalPulled,
            hasRemainingDirty: true,
          );
        }
        if (res.statusCode != 200) {
          return SyncResult(
            ok: false,
            message: '同步失败（HTTP ${res.statusCode}）',
            pushedCount: totalPushed,
            pulledCount: totalPulled,
            hasRemainingDirty: true,
          );
        }

        final data = jsonDecode(res.body) as Map<String, dynamic>;
        final nextCursor = (data['cursor'] as num?)?.toInt() ?? cursor;
        final changes = Map<String, dynamic>.from(data['changes'] as Map);
        final mismatchReason = _detectSchemaMismatch(data, changes);
        if (mismatchReason != null) {
          return SyncResult(
            ok: false,
            message: mismatchReason,
            pushedCount: totalPushed,
            pulledCount: totalPulled,
            hasRemainingDirty: true,
            schemaMismatch: true,
          );
        }

        final appliedRemote = await db.commitSyncResult(
          sentRevs: dirtyBatch.sentRevs,
          serverChanges: changes,
        );

        if (!await _isSameEpoch(startEpoch, startMemEpoch, cfg.serverUrl)) {
          return SyncResult(
            ok: false,
            message: '同步配置已切换，已中止写入游标',
            pushedCount: totalPushed,
            pulledCount: totalPulled,
          );
        }

        cursor = nextCursor;
        await prefs.setInt(_kLastSyncCursor, cursor);
        totalPushed += dirtyBatch.totalCount;
        totalPulled += appliedRemote;

        // 本页不满 35 条说明已经推完当前快照的脏数据，退出循环
        if (dirtyBatch.totalCount < 35) {
          break;
        }
      }

      // 节假日调休表每天最多热更新一次，不随 15 秒轮询重复请求
      final todayKey = KedaDateUtils.logicalToday();
      final lastHolidayDay = prefs.getString(_kLastHolidaySyncDay);
      var holidayUpdated = false;
      if (lastHolidayDay != todayKey &&
          await _isSameEpoch(startEpoch, startMemEpoch, cfg.serverUrl)) {
        final currentYear = DateTime.now().year;
        var allOk = true;
        for (final y in [currentYear, currentYear + 1]) {
          try {
            final hRes = await http
                .get(
                  Uri.parse('${cfg.serverUrl}/api/v1/holidays/$y'),
                  headers: {'Authorization': 'Bearer ${cfg.apiKey}'},
                )
                .timeout(const Duration(seconds: 5));
            if (!await _isSameEpoch(startEpoch, startMemEpoch, cfg.serverUrl)) {
              allOk = false;
              break;
            }
            if (hRes.statusCode == 200) {
              await db.saveHolidayOverride(y, hRes.body);
              holidayUpdated = true;
            } else if (hRes.statusCode != 404) {
              allOk = false;
            }
          } catch (_) {
            allOk = false;
          }
        }
        if (allOk &&
            await _isSameEpoch(startEpoch, startMemEpoch, cfg.serverUrl)) {
          await prefs.setString(_kLastHolidaySyncDay, todayKey);
        }
      }

      final remainingDirty = await db.hasDirtyChanges();
      final pulledTotal = totalPulled + (holidayUpdated ? 1 : 0);

      return SyncResult(
        ok: true,
        message: pulledTotal > 0 || totalPushed > 0
            ? '同步完成（上传 $totalPushed / 拉取 $totalPulled）'
            : '已是最新',
        pushedCount: totalPushed,
        pulledCount: pulledTotal,
        hasRemainingDirty: remainingDirty,
      );
    } catch (e) {
      return SyncResult(
        ok: false,
        message: '同步失败：$e',
        pushedCount: totalPushed,
        pulledCount: totalPulled,
        hasRemainingDirty: totalPushed > 0,
      );
    }
  }
}
