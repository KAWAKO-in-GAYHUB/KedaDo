import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:material_ui/material_ui.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../data/update_service.dart';

typedef ApkDownloadRunner = Future<String> Function(
  UpdateInfo info, {
  void Function(int received, int? total)? onProgress,
  void Function()? onVerifying,
  bool Function()? isCancelled,
  http.Client? client,
});

typedef ApkInstallRunner = Future<ApkInstallStatus> Function(String filePath);

Future<void> showInAppUpdateDialog(
  BuildContext context,
  UpdateInfo info, {
  ApkDownloadRunner? downloader,
  ApkInstallRunner? installer,
}) async {
  await showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => _UpdateInstallDialog(
      info: info,
      downloader: downloader,
      installer: installer,
    ),
  );
}

class _UpdateInstallDialog extends StatefulWidget {
  const _UpdateInstallDialog({
    required this.info,
    this.downloader,
    this.installer,
  });
  final UpdateInfo info;
  final ApkDownloadRunner? downloader;
  final ApkInstallRunner? installer;

  @override
  State<_UpdateInstallDialog> createState() => _UpdateInstallDialogState();
}

enum _InstallPhase {
  downloading,
  verifying,
  needsPermission,
  launched,
  failed,
}

class _UpdateInstallDialogState extends State<_UpdateInstallDialog> {
  _InstallPhase _phase = _InstallPhase.downloading;
  int _received = 0;
  int? _total;
  String? _apkPath;
  String? _error;
  bool _cancelled = false;
  bool _launchingInstall = false;
  http.Client? _activeClient;
  DateTime _lastProgressPaint = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  void initState() {
    super.initState();
    _total = widget.info.apkSize;
    _startDownloadAndInstall();
  }

  @override
  void dispose() {
    _cancelActiveDownload();
    super.dispose();
  }

  void _cancelActiveDownload() {
    _cancelled = true;
    final client = _activeClient;
    _activeClient = null;
    client?.close();
  }

  String _formatMb(int bytes) => (bytes / (1024 * 1024)).toStringAsFixed(1);

  Future<void> _startDownloadAndInstall() async {
    _cancelActiveDownload();
    final client = http.Client();
    _activeClient = client;
    _cancelled = false;
    _lastProgressPaint = DateTime.fromMillisecondsSinceEpoch(0);
    setState(() {
      _phase = _InstallPhase.downloading;
      _received = 0;
      _total = widget.info.apkSize;
      _error = null;
    });

    final runDownload = widget.downloader ??
        (
          UpdateInfo info, {
          void Function(int received, int? total)? onProgress,
          void Function()? onVerifying,
          bool Function()? isCancelled,
          http.Client? client,
        }) =>
            UpdateService.downloadApk(
              info,
              onProgress: onProgress,
              onVerifying: onVerifying,
              isCancelled: isCancelled,
              client: client,
            );

    try {
      final path = await runDownload(
        widget.info,
        client: client,
        isCancelled: () => _cancelled || !mounted,
        onProgress: (received, total) {
          if (!mounted || _cancelled) return;
          final now = DateTime.now();
          final isBoundary =
              received == 0 || (total != null && total > 0 && received >= total);
          if (!isBoundary &&
              now.difference(_lastProgressPaint).inMilliseconds < 80) {
            return;
          }
          _lastProgressPaint = now;
          setState(() {
            _received = received;
            if (total != null && total > 0) {
              _total = total;
            }
          });
        },
        onVerifying: () {
          if (!mounted || _cancelled) return;
          setState(() => _phase = _InstallPhase.verifying);
        },
      );
      if (!mounted || _cancelled) return;
      _apkPath = path;
      setState(() => _phase = _InstallPhase.verifying);
      await _triggerInstall();
    } on UpdateDownloadCancelledException {
      return;
    } catch (e) {
      if (!mounted || _cancelled) return;
      final msg = e.toString().replaceFirst(RegExp(r'^Exception:\s*'), '');
      setState(() {
        _phase = _InstallPhase.failed;
        _error = msg;
      });
    } finally {
      if (identical(_activeClient, client)) {
        _activeClient = null;
      }
      client.close();
    }
  }

  Future<void> _triggerInstall() async {
    final path = _apkPath;
    if (path == null || _launchingInstall) return;
    _launchingInstall = true;
    final runInstall = widget.installer ?? UpdateService.installApkFile;
    try {
      final status = await runInstall(path);
      if (!mounted) return;
      if (status == ApkInstallStatus.needsPermission) {
        setState(() => _phase = _InstallPhase.needsPermission);
      } else {
        setState(() => _phase = _InstallPhase.launched);
      }
    } catch (e) {
      if (!mounted) return;
      final msg = e.toString().replaceFirst(RegExp(r'^Exception:\s*'), '');
      setState(() {
        _phase = _InstallPhase.failed;
        _error = '拉起安装器失败：$msg';
      });
    } finally {
      _launchingInstall = false;
    }
  }

  Future<void> _openBrowserFallback() async {
    _cancelActiveDownload();
    final ok = await UpdateService.openReleaseUrl(widget.info.releaseUrl);
    if (!mounted) return;
    if (!ok) {
      await Clipboard.setData(ClipboardData(text: widget.info.releaseUrl));
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('未能直接打开浏览器，已复制 GitHub 下载链接')),
      );
    }
    if (mounted) {
      Navigator.of(context).pop();
    }
  }

  void _cancelAndClose() {
    _cancelActiveDownload();
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final isBusy =
        _phase == _InstallPhase.downloading || _phase == _InstallPhase.verifying;
    final progressValue = (_total != null && _total! > 0)
        ? (_received / _total!).clamp(0.0, 1.0)
        : null;
    final pctText =
        progressValue != null ? '${(progressValue * 100).round()}%' : '';

    return PopScope(
      canPop: !isBusy,
      child: AlertDialog(
        title: Text('更新至 v${widget.info.latestVersion ?? ""}'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (_phase == _InstallPhase.downloading) ...[
              Text(
                _total != null && _total! > 0
                    ? '正在下载安装包 $pctText（${_formatMb(_received)} / ${_formatMb(_total!)} MB）'
                    : '正在下载安装包（已下载 ${_formatMb(_received)} MB）',
                style: TextStyle(fontSize: 13, color: tokens.textPrimary),
              ),
              const SizedBox(height: 12),
              LinearProgressIndicator(value: progressValue),
            ] else if (_phase == _InstallPhase.verifying) ...[
              Text(
                '正在校验安装包完整性并启动安装程序…',
                style: TextStyle(fontSize: 13, color: tokens.textPrimary),
              ),
              const SizedBox(height: 12),
              const LinearProgressIndicator(),
            ] else if (_phase == _InstallPhase.needsPermission) ...[
              Text(
                '请先在系统设置中开启「允许来自此来源的应用」，开启后返回点击下方「继续安装」（无需重新下载）。',
                style: TextStyle(
                  fontSize: 13,
                  height: 1.45,
                  color: tokens.textPrimary,
                ),
              ),
            ] else if (_phase == _InstallPhase.launched) ...[
              Text(
                '已打开系统安装界面，请在系统弹窗中确认更新。如安装界面未弹出，可点击重新拉起。',
                style: TextStyle(
                  fontSize: 13,
                  height: 1.45,
                  color: tokens.textPrimary,
                ),
              ),
            ] else if (_phase == _InstallPhase.failed) ...[
              Text(
                _error ?? '更新失败',
                style: TextStyle(
                  fontSize: 13,
                  height: 1.45,
                  color: tokens.overdueRed,
                ),
              ),
            ],
          ],
        ),
        actions: [
          if (isBusy) ...[
            TextButton(
              onPressed: _cancelAndClose,
              child: const Text('取消下载'),
            ),
            TextButton(
              onPressed: _openBrowserFallback,
              child: const Text('改用浏览器下载'),
            ),
          ] else if (_phase == _InstallPhase.needsPermission) ...[
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('稍后安装'),
            ),
            FilledButton(
              onPressed: _triggerInstall,
              child: const Text('继续安装'),
            ),
          ] else if (_phase == _InstallPhase.launched) ...[
            TextButton(
              onPressed: _triggerInstall,
              child: const Text('重新拉起安装'),
            ),
            FilledButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('完成'),
            ),
          ] else ...[
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: const Text('取消'),
            ),
            TextButton(
              onPressed: _openBrowserFallback,
              child: const Text('前往 GitHub 下载'),
            ),
            FilledButton(
              onPressed: _startDownloadAndInstall,
              child: const Text('重试下载'),
            ),
          ],
        ],
      ),
    );
  }
}
