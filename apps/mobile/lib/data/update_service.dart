import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

class UpdateInfo {
  const UpdateInfo({
    required this.currentVersion,
    required this.latestVersion,
    required this.hasUpdate,
    required this.releaseUrl,
    required this.notes,
    required this.status,
  });

  final String currentVersion;
  final String? latestVersion;
  final bool hasUpdate;
  final String releaseUrl;
  final String notes;
  final String status; // 'ok' | 'no_release'
}

class _ParsedVersion {
  const _ParsedVersion(this.core, this.prerelease);
  final List<int> core;
  final List<String> prerelease;
}

class UpdateService {
  static const String currentVersion = '0.1.0';
  static const String repoUrl = 'https://github.com/KAWAKO-in-GAYHUB/KedaDo';
  static const String releasesPageUrl =
      'https://github.com/KAWAKO-in-GAYHUB/KedaDo/releases';
  static const String latestReleaseApiUrl =
      'https://api.github.com/repos/KAWAKO-in-GAYHUB/KedaDo/releases/latest';
  static const MethodChannel _channel = MethodChannel(
    'com.kedado.kedado_mobile/theme',
  );

  static String _stripSingleV(String raw) {
    final trimmed = raw.trim();
    if (trimmed.startsWith('v') || trimmed.startsWith('V')) {
      return trimmed.substring(1);
    }
    return trimmed;
  }

  static _ParsedVersion? _parseVersion(String raw) {
    final stripped = _stripSingleV(raw);
    if (stripped.isEmpty) return null;
    final withoutBuild = stripped.split('+').first;
    final dashIdx = withoutBuild.indexOf('-');
    final coreStr = dashIdx >= 0 ? withoutBuild.substring(0, dashIdx) : withoutBuild;
    final preStr = dashIdx >= 0 ? withoutBuild.substring(dashIdx + 1) : '';
    final core = <int>[];
    for (final seg in coreStr.split('.')) {
      final n = int.tryParse(seg);
      if (n == null || n < 0) return null;
      core.add(n);
    }
    if (core.isEmpty) return null;
    final prerelease = preStr.isEmpty ? const <String>[] : preStr.split('.');
    return _ParsedVersion(core, prerelease);
  }

  static int _compareVersions(_ParsedVersion a, _ParsedVersion b) {
    final maxCore = a.core.length > b.core.length ? a.core.length : b.core.length;
    for (var i = 0; i < maxCore; i++) {
      final av = i < a.core.length ? a.core[i] : 0;
      final bv = i < b.core.length ? b.core[i] : 0;
      if (av != bv) return av.compareTo(bv);
    }
    if (a.prerelease.isEmpty && b.prerelease.isEmpty) return 0;
    if (a.prerelease.isEmpty) return 1; // 正式版 > 预发布版
    if (b.prerelease.isEmpty) return -1;
    final maxPre = a.prerelease.length > b.prerelease.length
        ? a.prerelease.length
        : b.prerelease.length;
    for (var i = 0; i < maxPre; i++) {
      if (i >= a.prerelease.length) return -1;
      if (i >= b.prerelease.length) return 1;
      final ap = a.prerelease[i];
      final bp = b.prerelease[i];
      final an = int.tryParse(ap);
      final bn = int.tryParse(bp);
      int cmp;
      if (an != null && bn != null) {
        cmp = an.compareTo(bn);
      } else if (an != null) {
        cmp = -1;
      } else if (bn != null) {
        cmp = 1;
      } else {
        cmp = ap.compareTo(bp);
      }
      if (cmp != 0) return cmp;
    }
    return 0;
  }

  static bool isNewerVersion(String latest, String current) {
    final l = _parseVersion(latest);
    final c = _parseVersion(current);
    if (l == null || c == null) return false;
    return _compareVersions(l, c) > 0;
  }

  static bool isAllowedReleaseUrl(String raw) {
    if (raw.contains('..') || RegExp(r'[\x00-\x1F\x7F\s]').hasMatch(raw)) {
      return false;
    }
    final uri = Uri.tryParse(raw);
    if (uri == null) return false;
    if (uri.scheme.toLowerCase() != 'https') return false;
    if (uri.host.toLowerCase() != 'github.com') return false;
    if (uri.userInfo.isNotEmpty || uri.hasPort) return false;
    final segments = uri.pathSegments.where((s) => s.isNotEmpty).toList();
    return segments.length >= 2 &&
        segments[0] == 'KAWAKO-in-GAYHUB' &&
        segments[1] == 'KedaDo';
  }

  static Future<String> loadCurrentVersion() async {
    try {
      final v = await _channel.invokeMethod<String>('getAppVersion');
      if (v != null && v.trim().isNotEmpty) {
        return v.trim();
      }
    } catch (_) {
      // 测试环境或非 Android 平台回落内置版本号
    }
    return currentVersion;
  }

  static Future<UpdateInfo> checkForUpdate({
    http.Client? client,
    String? currentVersionOverride,
  }) async {
    final current = currentVersionOverride ?? await loadCurrentVersion();
    final httpClient = client ?? http.Client();
    try {
      final res = await httpClient
          .get(
            Uri.parse(latestReleaseApiUrl),
            headers: {
              'Accept': 'application/vnd.github+json',
              'User-Agent': 'KedaDo-Mobile/$current',
            },
          )
          .timeout(const Duration(seconds: 10));

      if (res.statusCode == 404) {
        return UpdateInfo(
          currentVersion: current,
          latestVersion: null,
          hasUpdate: false,
          releaseUrl: releasesPageUrl,
          notes: '',
          status: 'no_release',
        );
      }
      if (res.statusCode != 200) {
        throw Exception('GitHub 接口返回异常（HTTP ${res.statusCode}）');
      }
      final body = jsonDecode(res.body) as Map<String, dynamic>;
      final rawTag = (body['tag_name'] as String?)?.trim() ?? '';
      if (rawTag.isEmpty) {
        throw Exception('返回结果缺少版本号');
      }
      final latestClean = _stripSingleV(rawTag);
      final rawHtmlUrl = (body['html_url'] as String?)?.trim() ?? '';
      final releaseUrl =
          isAllowedReleaseUrl(rawHtmlUrl) ? rawHtmlUrl : releasesPageUrl;
      final notes = ((body['body'] as String?) ?? '').trim();

      return UpdateInfo(
        currentVersion: current,
        latestVersion: latestClean,
        hasUpdate: isNewerVersion(latestClean, current),
        releaseUrl: releaseUrl,
        notes: notes,
        status: 'ok',
      );
    } on TimeoutException {
      throw Exception('连接 GitHub 超时，请检查网络或代理后重试');
    } on SocketException {
      throw Exception('无法连接 GitHub，请检查网络或代理后重试');
    } finally {
      if (client == null) {
        httpClient.close();
      }
    }
  }

  static Future<bool> openReleaseUrl(String url) async {
    if (!isAllowedReleaseUrl(url)) return false;
    try {
      final ok = await _channel.invokeMethod<bool>('openUrl', {'url': url});
      return ok ?? false;
    } catch (_) {
      return false;
    }
  }
}
