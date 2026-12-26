import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

enum ApkInstallStatus { launched, needsPermission }

class UpdateDownloadCancelledException implements Exception {
  const UpdateDownloadCancelledException();
  @override
  String toString() => '已取消下载';
}

class UpdateInfo {
  const UpdateInfo({
    required this.currentVersion,
    required this.latestVersion,
    required this.hasUpdate,
    required this.releaseUrl,
    required this.notes,
    required this.status,
    this.apkDownloadUrl,
    this.apkSize,
    this.apkSha256,
  });

  final String currentVersion;
  final String? latestVersion;
  final bool hasUpdate;
  final String releaseUrl;
  final String notes;
  final String status; // 'ok' | 'no_release'
  final String? apkDownloadUrl;
  final int? apkSize;
  final String? apkSha256;

  bool get canInAppUpdate =>
      hasUpdate &&
      apkDownloadUrl != null &&
      UpdateService.isAllowedApkDownloadUrl(apkDownloadUrl!);
}

class _ParsedVersion {
  const _ParsedVersion(this.core, this.prerelease);
  final List<int> core;
  final List<String> prerelease;
}

class UpdateService {
  static const String currentVersion = '0.1.1';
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
    if (raw.contains('..') ||
        raw.contains('\\') ||
        RegExp(r'[\x00-\x1F\x7F\s]').hasMatch(raw)) {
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
        segments[1] == 'KedaDo' &&
        segments.every((s) => s != '.' && s != '..');
  }

  static bool isAllowedApkDownloadUrl(String raw) {
    if (!isAllowedReleaseUrl(raw)) return false;
    final uri = Uri.parse(raw);
    final segments = uri.pathSegments.where((s) => s.isNotEmpty).toList();
    return segments.length == 6 &&
        segments[2] == 'releases' &&
        segments[3] == 'download' &&
        segments[5].toLowerCase().endsWith('.apk');
  }

  static String? _parseSha256Digest(dynamic rawDigest) {
    if (rawDigest is! String) return null;
    final trimmed = rawDigest.trim().toLowerCase();
    if (!trimmed.startsWith('sha256:')) return null;
    final hex = trimmed.substring('sha256:'.length);
    if (RegExp(r'^[0-9a-f]{64}$').hasMatch(hex)) {
      return hex;
    }
    return null;
  }

  static ({String url, int? size, String? sha256})? extractAndroidApkAsset(
    Map<String, dynamic> releaseJson,
  ) {
    final assets = releaseJson['assets'];
    if (assets is! List) return null;
    Map<String, dynamic>? fallback;
    Map<String, dynamic>? preferred;
    for (final raw in assets) {
      if (raw is! Map) continue;
      final asset = Map<String, dynamic>.from(raw);
      final name = (asset['name'] as String?)?.trim() ?? '';
      final url = (asset['browser_download_url'] as String?)?.trim() ?? '';
      if (!name.toLowerCase().endsWith('.apk')) continue;
      if (!isAllowedApkDownloadUrl(url)) continue;
      if (name.toLowerCase().contains('kedado-mobile')) {
        preferred = asset;
        break;
      }
      fallback ??= asset;
    }
    final chosen = preferred ?? fallback;
    if (chosen == null) return null;
    final url = (chosen['browser_download_url'] as String).trim();
    final rawSize = chosen['size'];
    final size = rawSize is int && rawSize > 0 ? rawSize : null;
    final sha256 = _parseSha256Digest(chosen['digest']);
    return (url: url, size: size, sha256: sha256);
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
      final apk = extractAndroidApkAsset(body);

      return UpdateInfo(
        currentVersion: current,
        latestVersion: latestClean,
        hasUpdate: isNewerVersion(latestClean, current),
        releaseUrl: releaseUrl,
        notes: notes,
        status: 'ok',
        apkDownloadUrl: apk?.url,
        apkSize: apk?.size,
        apkSha256: apk?.sha256,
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

  static Future<bool> _verifyApkSha256(String path, String expectedHex) async {
    final matched = await _channel.invokeMethod<bool>('verifyFileSha256', {
      'path': path,
      'expected': expectedHex,
    });
    return matched == true;
  }

  static Future<String> downloadApk(
    UpdateInfo info, {
    void Function(int received, int? total)? onProgress,
    void Function()? onVerifying,
    bool Function()? isCancelled,
    http.Client? client,
    Directory? cacheDirOverride,
    bool verifySha256 = true,
  }) async {
    final downloadUrl = info.apkDownloadUrl;
    if (downloadUrl == null || !isAllowedApkDownloadUrl(downloadUrl)) {
      throw Exception('当前版本未提供有效的官方 APK 下载地址');
    }
    if (isCancelled?.call() == true) {
      throw const UpdateDownloadCancelledException();
    }

    final baseCache = cacheDirOverride ?? await getTemporaryDirectory();
    final updatesDir = Directory(p.join(baseCache.path, 'updates'));
    if (!await updatesDir.exists()) {
      await updatesDir.create(recursive: true);
    }

    final safeVersion = (info.latestVersion ?? 'latest')
        .replaceAll(RegExp(r'[^0-9A-Za-z._-]'), '_');
    final finalPath = p.join(updatesDir.path, 'kedado-v$safeVersion.apk');
    final existingTarget = File(finalPath);

    // 若目标版本 APK 已存在且可通过完整性校验，直接复用（避免系统授权重启后重复下载）
    if (await existingTarget.exists() &&
        verifySha256 &&
        info.apkSha256 != null) {
      onVerifying?.call();
      try {
        if (await _verifyApkSha256(finalPath, info.apkSha256!)) {
          if (isCancelled?.call() == true) {
            throw const UpdateDownloadCancelledException();
          }
          return finalPath;
        }
      } catch (e) {
        if (e is UpdateDownloadCancelledException) rethrow;
      }
      try {
        await existingTarget.delete();
      } catch (_) {}
    }

    // 清理其他旧版本残余安装包，避免占用缓存空间
    await for (final entity in updatesDir.list()) {
      if (entity is File &&
          (entity.path.endsWith('.apk') || entity.path.endsWith('.part'))) {
        try {
          await entity.delete();
        } catch (_) {}
      }
    }

    final uniqueSuffix = DateTime.now().microsecondsSinceEpoch;
    final partFile = File('$finalPath.$uniqueSuffix.part');
    final httpClient = client ?? http.Client();
    IOSink? sink;
    var renamed = false;
    var verified = false;

    try {
      final req = http.Request('GET', Uri.parse(downloadUrl))
        ..headers['User-Agent'] = 'KedaDo-Mobile/${info.currentVersion}'
        ..headers['Accept'] = 'application/octet-stream';
      final response = await httpClient
          .send(req)
          .timeout(const Duration(seconds: 20));
      if (isCancelled?.call() == true) {
        throw const UpdateDownloadCancelledException();
      }
      if (response is http.BaseResponseWithUrl) {
        final finalUrl = (response as http.BaseResponseWithUrl).url;
        if (finalUrl.scheme.toLowerCase() != 'https') {
          throw Exception('拒绝不安全的非 HTTPS 下载重定向');
        }
      }
      if (response.statusCode != 200) {
        throw Exception('下载安装包失败（HTTP ${response.statusCode}）');
      }

      final totalBytes =
          (response.contentLength != null && response.contentLength! > 0)
              ? response.contentLength
              : info.apkSize;
      var received = 0;
      sink = partFile.openWrite();
      onProgress?.call(0, totalBytes);

      await for (final chunk in response.stream.timeout(
        const Duration(seconds: 30),
      )) {
        if (isCancelled?.call() == true) {
          throw const UpdateDownloadCancelledException();
        }
        sink.add(chunk);
        received += chunk.length;
        onProgress?.call(received, totalBytes);
      }
      await sink.flush();
      await sink.close();
      sink = null;

      if (isCancelled?.call() == true) {
        throw const UpdateDownloadCancelledException();
      }
      if (received <= 0) {
        throw Exception('下载的安装包为空');
      }
      if (totalBytes != null && totalBytes > 0 && received != totalBytes) {
        throw Exception('安装包下载不完整，请重试');
      }

      if (await existingTarget.exists()) {
        await existingTarget.delete();
      }
      await partFile.rename(finalPath);
      renamed = true;

      if (verifySha256 && info.apkSha256 != null) {
        onVerifying?.call();
        if (isCancelled?.call() == true) {
          throw const UpdateDownloadCancelledException();
        }
        final matched = await _verifyApkSha256(finalPath, info.apkSha256!);
        if (!matched) {
          throw Exception('安装包完整性校验（SHA-256）失败，已中止安装');
        }
      }
      if (isCancelled?.call() == true) {
        throw const UpdateDownloadCancelledException();
      }
      verified = true;
      return finalPath;
    } on UpdateDownloadCancelledException {
      rethrow;
    } on TimeoutException {
      throw Exception('下载安装包超时，请检查网络或代理后重试');
    } on SocketException {
      if (isCancelled?.call() == true) {
        throw const UpdateDownloadCancelledException();
      }
      throw Exception('下载安装包时网络中断，请重试');
    } on http.ClientException {
      if (isCancelled?.call() == true) {
        throw const UpdateDownloadCancelledException();
      }
      throw Exception('下载安装包时连接中断，请重试');
    } finally {
      try {
        await sink?.close();
      } catch (_) {}
      if (!renamed) {
        try {
          if (await partFile.exists()) await partFile.delete();
        } catch (_) {}
      }
      if (renamed && !verified) {
        try {
          if (await File(finalPath).exists()) await File(finalPath).delete();
        } catch (_) {}
      }
      if (client == null) {
        httpClient.close();
      }
    }
  }

  static Future<ApkInstallStatus> installApkFile(String filePath) async {
    final result = await _channel.invokeMethod<String>('installApk', {
      'path': filePath,
    });
    if (result == 'needs_permission') {
      return ApkInstallStatus.needsPermission;
    }
    if (result == 'launched') {
      return ApkInstallStatus.launched;
    }
    throw Exception('未能拉起系统安装程序');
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
