import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import '../../core/theme/app_theme_tokens.dart';
import '../../data/app_store.dart';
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

  @override
  void initState() {
    super.initState();
    _urlCtrl = TextEditingController(text: widget.store.syncConfig.serverUrl);
    _keyCtrl = TextEditingController(text: widget.store.syncConfig.apiKey);
    _rolloverHour = widget.store.syncConfig.dayRolloverHour;
  }

  @override
  void dispose() {
    _urlCtrl.dispose();
    _keyCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tokens = context.tokens;
    final mcpUrl = _urlCtrl.text.trim().isEmpty
        ? 'https://your-kedado-host/mcp'
        : '${_urlCtrl.text.trim().replaceAll(RegExp(r'/+$'), '')}/mcp';

    return Scaffold(
      appBar: AppBar(title: const Text('设置与同步')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 96),
        children: [
          // 1. 云端同步与 AI Agent 接入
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
                              SnackBar(content: Text('全量重同步：${res.message}')),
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
                  style: TextStyle(fontSize: 12, color: tokens.textSecondary),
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
                          style:
                              TextStyle(fontSize: 12, color: tokens.textMuted),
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

          // 2. 提醒权限与国产 ROM 防杀指南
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
                      final ok =
                          await NotificationService.instance.requestPermissions();
                      await widget.store.verifyAlarmsOnResume();
                      if (!context.mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(
                            ok ? '通知与精确闹钟权限已开启' : '请在系统设置中手动授予通知与精确闹钟权限',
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
          const SizedBox(height: 12),

          // 3. 主题与皮肤（V1 极简高效浅色 + 后续 TODO）
          _SettingsCard(
            title: '视觉风格与主题',
            children: [
              for (final preset in AppThemePreset.values)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  dense: true,
                  leading: Icon(
                    preset.implemented
                        ? Icons.check_circle
                        : Icons.schedule_outlined,
                    size: 18,
                    color: preset.implemented ? tokens.accent : tokens.textMuted,
                  ),
                  title: Text(
                    preset.displayName,
                    style: TextStyle(
                      fontSize: 14,
                      color: preset.implemented
                          ? tokens.textPrimary
                          : tokens.textMuted,
                    ),
                  ),
                  trailing: Text(
                    preset.implemented ? '已启用' : '计划中',
                    style: TextStyle(
                      fontSize: 12,
                      color:
                          preset.implemented ? tokens.accent : tokens.textMuted,
                    ),
                  ),
                ),
            ],
          ),
        ],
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
