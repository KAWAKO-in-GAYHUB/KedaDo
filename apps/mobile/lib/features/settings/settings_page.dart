import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../data/app_store.dart';
import '../../data/update_service.dart';
import '../common/update_install_dialog.dart';
import '../../platform/notification_service.dart';

class SettingsPage extends StatefulWidget {
  const SettingsPage({super.key, required this.store});
  final AppStore store;

  @override
  State<SettingsPage> createState() => _SettingsPageState();
}

class _SettingsPageState extends State<SettingsPage> {
  late final TextEditingController _urlCtrl;
  late final TextEditingController _keyCtrl;
  late int _rolloverHour;
  String? _testStatus;
  bool _testing = false;
  bool _checkingUpdate = false;
  bool _manualUpdateChecked = false;
  String _appVersion = UpdateService.currentVersion;
  String? _updateError;

  @override
  void initState() {
    super.initState();
    _urlCtrl = TextEditingController(text: widget.store.syncConfig.serverUrl);
    _keyCtrl = TextEditingController(text: widget.store.syncConfig.apiKey);
    _rolloverHour = widget.store.syncConfig.dayRolloverHour;
    UpdateService.loadCurrentVersion().then((v) {
      if (mounted && v != _appVersion) {
        setState(() => _appVersion = v);
      }
    });
  }

  @override
  void dispose() {
    _urlCtrl.dispose();
    _keyCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: widget.store,
      builder: (context, _) {
        final tokens = context.tokens;
        final mcpUrl = _urlCtrl.text.trim().isEmpty
            ? 'https://your-kedado-host/mcp'
            : '${_urlCtrl.text.trim().replaceAll(RegExp(r'/+$'), '')}/mcp';
        final updateInfo = widget.store.updateInfo;
        final hasUpdate =
            updateInfo != null &&
            updateInfo.hasUpdate &&
            updateInfo.latestVersion != null;
        final showUpdateStatus =
            updateInfo != null &&
            (hasUpdate ||
                (_manualUpdateChecked &&
                    !_checkingUpdate &&
                    _updateError == null));

        return Scaffold(
          appBar: AppBar(title: const Text('设置与同步')),
          body: ListView(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 96),
            children: [
              // 1. 版本与更新
              _SettingsCard(
                title: '版本与更新',
                children: [
                  Row(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(10),
                        child: Image.asset(
                          'assets/images/app_icon.png',
                          width: 40,
                          height: 40,
                          fit: BoxFit.cover,
                          semanticLabel: '刻答清单图标',
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '当前版本：v$_appVersion',
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w600,
                                color: tokens.textPrimary,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              '刻答清单（KedaDo）移动版',
                              style: TextStyle(
                                fontSize: 12,
                                color: tokens.textSecondary,
                              ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      FilledButton.tonal(
                        onPressed: _checkingUpdate
                            ? null
                            : () async {
                                setState(() {
                                  _checkingUpdate = true;
                                  _manualUpdateChecked = false;
                                  _updateError = null;
                                });
                                try {
                                  await widget.store.checkForUpdateManual(
                                    currentVersionOverride: _appVersion,
                                  );
                                  if (!mounted) return;
                                  setState(() => _manualUpdateChecked = true);
                                } catch (e) {
                                  if (!mounted) return;
                                  final msg = e.toString().replaceFirst(
                                        RegExp(r'^Exception:\s*'),
                                        '',
                                      );
                                  setState(
                                    () => _updateError = '检查更新失败：$msg',
                                  );
                                } finally {
                                  if (mounted) {
                                    setState(() => _checkingUpdate = false);
                                  }
                                }
                              },
                        child: Text(_checkingUpdate ? '检查中…' : '检查更新'),
                      ),
                    ],
                  ),
                  if (_updateError != null) ...[
                    const SizedBox(height: 8),
                    Text(
                      _updateError!,
                      style: TextStyle(fontSize: 12.5, color: tokens.overdueRed),
                    ),
                  ],
                  if (showUpdateStatus) ...[
                    const SizedBox(height: 10),
                    if (hasUpdate) ...[
                      Text(
                        '发现新版本：v${updateInfo.latestVersion}（当前 v${updateInfo.currentVersion}）',
                        style: TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                          color: tokens.accent,
                        ),
                      ),
                      if (updateInfo.notes.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Container(
                          width: double.infinity,
                          constraints: const BoxConstraints(maxHeight: 160),
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: tokens.surfaceSubtleBg,
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: SingleChildScrollView(
                            child: Text(
                              updateInfo.notes,
                              style: TextStyle(
                                fontSize: 12,
                                color: tokens.textSecondary,
                              ),
                            ),
                          ),
                        ),
                      ],
                      const SizedBox(height: 10),
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          if (updateInfo.canInAppUpdate)
                            FilledButton.icon(
                              onPressed: () => showInAppUpdateDialog(
                                context,
                                updateInfo,
                              ),
                              icon: const Icon(
                                Icons.download_rounded,
                                size: 16,
                              ),
                              label: const Text('立即下载并更新'),
                            ),
                          if (updateInfo.canInAppUpdate)
                            OutlinedButton.icon(
                              onPressed: () async {
                                final ok = await UpdateService.openReleaseUrl(
                                  updateInfo.releaseUrl,
                                );
                                if (!ok && context.mounted) {
                                  await Clipboard.setData(
                                    ClipboardData(text: updateInfo.releaseUrl),
                                  );
                                  if (!context.mounted) return;
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(
                                      content: Text(
                                        '未能直接打开浏览器，已复制 GitHub 下载链接',
                                      ),
                                    ),
                                  );
                                }
                              },
                              icon: const Icon(
                                Icons.open_in_new_rounded,
                                size: 16,
                              ),
                              label: const Text('前往 GitHub 下载'),
                            )
                          else
                            FilledButton.icon(
                              onPressed: () async {
                                final ok = await UpdateService.openReleaseUrl(
                                  updateInfo.releaseUrl,
                                );
                                if (!ok && context.mounted) {
                                  await Clipboard.setData(
                                    ClipboardData(text: updateInfo.releaseUrl),
                                  );
                                  if (!context.mounted) return;
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(
                                      content: Text(
                                        '未能直接打开浏览器，已复制 GitHub 下载链接',
                                      ),
                                    ),
                                  );
                                }
                              },
                              icon: const Icon(
                                Icons.open_in_new_rounded,
                                size: 16,
                              ),
                              label: const Text('前往 GitHub 下载'),
                            ),
                          OutlinedButton(
                            onPressed: () async {
                              await Clipboard.setData(
                                ClipboardData(text: updateInfo.releaseUrl),
                              );
                              if (!context.mounted) return;
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(content: Text('已复制 GitHub 下载链接')),
                              );
                            },
                            child: const Text('复制链接'),
                          ),
                        ],
                      ),
                    ] else ...[
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          Text(
                            updateInfo.status == 'no_release'
                                ? '当前已是最新版本（GitHub 暂未发布正式版本包）'
                                : '当前已是最新版本（v${updateInfo.currentVersion}）',
                            style: TextStyle(
                              fontSize: 12.5,
                              color: tokens.textSecondary,
                            ),
                          ),
                          TextButton(
                            onPressed: () async {
                              final ok = await UpdateService.openReleaseUrl(
                                updateInfo.releaseUrl,
                              );
                              if (!ok && context.mounted) {
                                await Clipboard.setData(
                                  ClipboardData(text: updateInfo.releaseUrl),
                                );
                                if (!context.mounted) return;
                                ScaffoldMessenger.of(context).showSnackBar(
                                  const SnackBar(
                                    content: Text('已复制 GitHub 仓库链接'),
                                  ),
                                );
                              }
                            },
                            child: const Text('查看 GitHub'),
                          ),
                        ],
                      ),
                    ],
                  ],
                ],
              ),
              const SizedBox(height: 12),

              // 2. 主题（深浅色独立切换 + 3 套风格）
              _SettingsCard(
                title: '主题',
                children: [
                  Text(
                    '外观模式',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: tokens.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 8),
                  SizedBox(
                    width: double.infinity,
                    child: SegmentedButton<AppBrightnessMode>(
                      showSelectedIcon: false,
                      style: const ButtonStyle(
                        visualDensity: VisualDensity.compact,
                        padding: WidgetStatePropertyAll(
                          EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                        ),
                      ),
                      segments: const [
                        ButtonSegment(
                          value: AppBrightnessMode.light,
                          icon: Icon(Icons.light_mode_outlined, size: 15),
                          label: Text(
                            '浅色',
                            maxLines: 1,
                            softWrap: false,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        ButtonSegment(
                          value: AppBrightnessMode.dark,
                          icon: Icon(Icons.dark_mode_outlined, size: 15),
                          label: Text(
                            '深色',
                            maxLines: 1,
                            softWrap: false,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        ButtonSegment(
                          value: AppBrightnessMode.system,
                          icon: Icon(Icons.brightness_auto_outlined, size: 15),
                          label: Text(
                            '跟随系统',
                            maxLines: 1,
                            softWrap: false,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ],
                      selected: {widget.store.brightnessMode},
                      onSelectionChanged: (selection) {
                        widget.store.setBrightnessMode(selection.first);
                      },
                    ),
                  ),
                  const SizedBox(height: 14),
                  Text(
                    '视觉风格',
                    style: TextStyle(
                      fontSize: 12.5,
                      fontWeight: FontWeight.w600,
                      color: tokens.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 8),
                  for (final style in AppThemeStyle.values) ...[
                    _ThemeStyleOptionTile(
                      style: style,
                      selected: widget.store.themeStyle == style,
                      brightness: tokens.brightness,
                      dynamicSeedColor: widget.store.dynamicSeedColor,
                      onTap: () => widget.store.setThemeStyle(style),
                    ),
                    if (style != AppThemeStyle.values.last)
                      const SizedBox(height: 8),
                  ],
                ],
              ),
              const SizedBox(height: 12),

              // 3. 云端同步与 AI Agent 接入
              _SettingsCard(
                title: '云端同步 & AI Agent 联动（MCP / REST）',
                children: [
                  TextField(
                    controller: _urlCtrl,
                    decoration: const InputDecoration(
                      labelText: '服务端地址（Docker 自托管或 CF Workers）',
                      hintText: 'http://192.168.1.10:8787',
                    ),
                    onChanged: (_) => setState(() {}),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _keyCtrl,
                    obscureText: true,
                    decoration: const InputDecoration(
                      labelText: 'Bearer API Key',
                      hintText: '与服务端 KEDADO_API_KEY 一致',
                    ),
                  ),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      const Text('每日清单换日时间', style: TextStyle(fontSize: 13.5)),
                      const Spacer(),
                      DropdownButton<int>(
                        value: _rolloverHour,
                        items: List.generate(
                          8,
                          (h) => DropdownMenuItem(
                            value: h,
                            child: Text('凌晨 0$h:00'),
                          ),
                        ),
                        onChanged: (v) {
                          if (v != null) setState(() => _rolloverHour = v);
                        },
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      FilledButton(
                        onPressed: () async {
                          await widget.store.saveSyncSettings(
                            serverUrl: _urlCtrl.text,
                            apiKey: _keyCtrl.text,
                            dayRolloverHour: _rolloverHour,
                          );
                          if (!context.mounted) return;
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('配置已保存')),
                          );
                        },
                        child: const Text('保存配置'),
                      ),
                      OutlinedButton(
                        onPressed: _testing
                            ? null
                            : () async {
                                setState(() {
                                  _testing = true;
                                  _testStatus = null;
                                });
                                final res = await widget.store.testConnection(
                                  _urlCtrl.text,
                                  _keyCtrl.text,
                                );
                                if (mounted) {
                                  setState(() {
                                    _testing = false;
                                    _testStatus = res.message;
                                  });
                                }
                              },
                        child: Text(_testing ? '测试中...' : '测试连接'),
                      ),
                      OutlinedButton.icon(
                        onPressed: widget.store.isSyncing
                            ? null
                            : () async {
                                await widget.store.saveSyncSettings(
                                  serverUrl: _urlCtrl.text,
                                  apiKey: _keyCtrl.text,
                                  dayRolloverHour: _rolloverHour,
                                );
                                final res = await widget.store.syncNow();
                                if (!context.mounted) return;
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text(res.message)),
                                );
                              },
                        icon: const Icon(Icons.sync, size: 16),
                        label: const Text('立即同步'),
                      ),
                      TextButton(
                        onPressed: widget.store.isSyncing
                            ? null
                            : () async {
                                await widget.store.saveSyncSettings(
                                  serverUrl: _urlCtrl.text,
                                  apiKey: _keyCtrl.text,
                                  dayRolloverHour: _rolloverHour,
                                );
                                final res = await widget.store.fullResync();
                                if (!context.mounted) return;
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(
                                    content: Text('全量重同步：${res.message}'),
                                  ),
                                );
                              },
                        child: const Text('全量重同步'),
                      ),
                    ],
                  ),
                  if (_testStatus != null ||
                      widget.store.lastSyncMessage != null) ...[
                    const SizedBox(height: 8),
                    Text(
                      _testStatus ?? widget.store.lastSyncMessage ?? '',
                      style:
                          TextStyle(fontSize: 12, color: tokens.textSecondary),
                    ),
                  ],
                  const Divider(height: 20),
                  Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              'AI Agent MCP 端点',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: tokens.textSecondary,
                              ),
                            ),
                            Text(
                              mcpUrl,
                              style: TextStyle(
                                fontSize: 12,
                                color: tokens.textMuted,
                              ),
                            ),
                          ],
                        ),
                      ),
                      IconButton(
                        tooltip: '复制 MCP 地址',
                        onPressed: () {
                          Clipboard.setData(ClipboardData(text: mcpUrl));
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('已复制 MCP 端点地址')),
                          );
                        },
                        icon: const Icon(Icons.copy, size: 18),
                      ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: 12),

              // 4. 提醒权限与国产 ROM 防杀指南
              _SettingsCard(
                title: '提醒与防杀后台检查',
                children: [
                  Text(
                    '当前已滚动注册未来 30 天内的本地闹钟：${widget.store.scheduledAlarmCount} 条',
                    style: TextStyle(fontSize: 13.5, color: tokens.textPrimary),
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      FilledButton.tonal(
                        onPressed: () async {
                          final ok = await NotificationService.instance
                              .requestPermissions();
                          await widget.store.verifyAlarmsOnResume();
                          if (!context.mounted) return;
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(
                                ok
                                    ? '通知与精确闹钟权限已开启'
                                    : '请在系统设置中手动授予通知与精确闹钟权限',
                              ),
                            ),
                          );
                        },
                        child: const Text('申请通知与精确闹钟权限'),
                      ),
                      OutlinedButton(
                        onPressed: () =>
                            NotificationService.instance.sendTestNotification(),
                        child: const Text('发送测试提醒'),
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Text(
                    '国产手机防漏提醒建议：\n1. 在系统「应用管理 → 刻答清单 → 省电策略」选择「无限制」；\n2. 开启「允许后台自启动」以保证重启与跨天小组件自动刷新；\n3. 允许「闹钟和提醒」精确闹钟权限。',
                    style: TextStyle(
                      fontSize: 12,
                      height: 1.5,
                      color: tokens.textSecondary,
                    ),
                  ),
                ],
              ),
            ],
          ),
        );
      },
    );
  }
}

class _ThemeStyleOptionTile extends StatelessWidget {
  const _ThemeStyleOptionTile({
    required this.style,
    required this.selected,
    required this.brightness,
    required this.dynamicSeedColor,
    required this.onTap,
  });

  final AppThemeStyle style;
  final bool selected;
  final Brightness brightness;
  final Color? dynamicSeedColor;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final preview = AppThemeTokens.resolve(
      style: style,
      brightness: brightness,
      dynamicSeedColor: dynamicSeedColor,
    );
    final subtitleText = style == AppThemeStyle.materialYou
        ? (dynamicSeedColor != null
            ? '已读取当前系统壁纸动态主色'
            : '当前设备不支持动态取色，已启用莫奈紫蓝配色')
        : style.subtitle;

    return Material(
      color: selected ? tokens.accentSoft : tokens.surfaceSubtleBg,
      borderRadius: BorderRadius.circular(tokens.cardRadius),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(tokens.cardRadius),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(tokens.cardRadius),
            border: Border.all(
              color: selected ? tokens.accent : tokens.borderSubtle,
              width: selected ? 1.5 : 1,
            ),
          ),
          child: Row(
            children: [
              // 主题色板预览胶囊（展示背景 + 卡片 + 主色）
              Container(
                width: 40,
                height: 40,
                padding: const EdgeInsets.all(4),
                decoration: BoxDecoration(
                  color: preview.canvasBg,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: preview.borderSubtle),
                ),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Container(
                      height: 11,
                      decoration: BoxDecoration(
                        color: preview.accent,
                        borderRadius: BorderRadius.circular(4),
                      ),
                    ),
                    Row(
                      children: [
                        Expanded(
                          child: Container(
                            height: 14,
                            decoration: BoxDecoration(
                              color: preview.surfaceBg,
                              borderRadius: BorderRadius.circular(4),
                              border: Border.all(
                                color: preview.borderSubtle,
                                width: 0.7,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 3),
                        Container(
                          width: 10,
                          height: 14,
                          decoration: BoxDecoration(
                            color: preview.accentSoft,
                            borderRadius: BorderRadius.circular(4),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      style.displayName,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                        color: tokens.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      subtitleText,
                      style: TextStyle(
                        fontSize: 11.5,
                        color: tokens.textSecondary,
                      ),
                    ),
                  ],
                ),
              ),
              Icon(
                selected ? Icons.check_circle : Icons.radio_button_unchecked,
                size: 20,
                color: selected ? tokens.accent : tokens.textMuted,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SettingsCard extends StatelessWidget {
  const _SettingsCard({required this.title, required this.children});
  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: tokens.surfaceBg,
        borderRadius: BorderRadius.circular(tokens.cardRadius),
        border: Border.all(color: tokens.borderSubtle),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: TextStyle(
              fontSize: 14.5,
              fontWeight: FontWeight.w700,
              color: tokens.textPrimary,
            ),
          ),
          const SizedBox(height: 10),
          ...children,
        ],
      ),
    );
  }
}
