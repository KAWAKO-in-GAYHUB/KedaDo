import 'dart:async';
import 'package:cupertino_ui/cupertino_ui.dart' show GlobalCupertinoLocalizations;
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_localizations/flutter_localizations.dart'
    show GlobalWidgetsLocalizations;
import 'core/theme/app_theme_tokens.dart';
import 'core/utils/date_utils.dart';
import 'data/app_store.dart';
import 'data/local_db.dart';
import 'data/update_service.dart';
import 'features/calendar/calendar_page.dart';
import 'features/common/update_install_dialog.dart';
import 'features/daily/daily_page.dart';
import 'features/settings/settings_page.dart';
import 'features/special_days/special_days_page.dart';
import 'features/todos/todos_page.dart';
import 'platform/notification_service.dart';
import 'platform/widget_bridge_service.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await NotificationService.instance.init();
  final db = await LocalDb.open();
  final store = AppStore(db: db);
  // 仅加载本地 SQLite 立即渲染首屏，绝不因网络同步卡住启动
  await store.loadLocalOnly();
  runApp(KedaDoApp(store: store));
  unawaited(store.initializeBackgroundServices());
}

class KedaDoApp extends StatelessWidget {
  const KedaDoApp({super.key, required this.store});
  final AppStore store;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        return MaterialApp(
          title: '刻答清单',
          debugShowCheckedModeBanner: false,
          theme: store.lightThemeData,
          darkTheme: store.darkThemeData,
          themeMode: store.themeMode,
          locale: const Locale('zh', 'CN'),
          supportedLocales: const [Locale('zh', 'CN'), Locale('en', 'US')],
          localizationsDelegates: const [
            GlobalMaterialLocalizations.delegate,
            GlobalWidgetsLocalizations.delegate,
            GlobalCupertinoLocalizations.delegate,
          ],
          home: KedaDoShell(store: store),
        );
      },
    );
  }
}

class KedaDoShell extends StatefulWidget {
  const KedaDoShell({super.key, required this.store});
  final AppStore store;

  @override
  State<KedaDoShell> createState() => _KedaDoShellState();
}

class _KedaDoShellState extends State<KedaDoShell> with WidgetsBindingObserver {
  static const MethodChannel _nativeEventsChannel =
      MethodChannel('com.kedado.kedado_mobile/native_events');

  int _tabIndex = 0;
  StreamSubscription<Uri?>? _widgetSub;
  Timer? _foregroundTimer;
  bool _showingMismatchDialog = false;
  bool _showingUpdateDialog = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.store.addListener(_onStoreChanged);
    _nativeEventsChannel.setMethodCallHandler((call) async {
      if (call.method == 'onNativeDataChanged') {
        await widget.store.reloadFromExternalChange();
      }
    });
    _initWidgetLinks();
    _startForegroundTimer();
    _onStoreChanged();
  }

  void _onStoreChanged() {
    if (!mounted) return;
    final msg = widget.store.syncMismatchMessage;
    if (msg != null && !_showingMismatchDialog && !_showingUpdateDialog) {
      _showingMismatchDialog = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) {
          _showingMismatchDialog = false;
          return;
        }
        try {
          await showDialog<void>(
            context: context,
            barrierDismissible: true,
            builder: (ctx) => AlertDialog(
              title: const Text('同步已暂停：服务端版本不匹配'),
              content: Text(msg),
              actions: [
                TextButton(
                  onPressed: () {
                    Navigator.of(ctx).pop();
                    setState(() => _tabIndex = 4);
                  },
                  child: const Text('前往设置'),
                ),
                FilledButton(
                  onPressed: () => Navigator.of(ctx).pop(),
                  child: const Text('我知道了'),
                ),
              ],
            ),
          );
        } finally {
          widget.store.clearSyncMismatchAlert();
          _showingMismatchDialog = false;
          _onStoreChanged();
        }
      });
      return;
    }

    final update = widget.store.pendingUpdateAlert;
    if (update != null &&
        update.hasUpdate &&
        update.latestVersion != null &&
        !_showingUpdateDialog &&
        !_showingMismatchDialog) {
      _showingUpdateDialog = true;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted) {
          _showingUpdateDialog = false;
          return;
        }
        try {
          await showDialog<void>(
            context: context,
            barrierDismissible: true,
            builder: (ctx) {
              final tokens = ctx.tokens;
              return AlertDialog(
                title: Text('发现新版本 v${update.latestVersion}'),
                content: SingleChildScrollView(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '当前版本：v${update.currentVersion}',
                        style: TextStyle(
                          fontSize: 13,
                          color: tokens.textSecondary,
                        ),
                      ),
                      if (update.notes.isNotEmpty) ...[
                        const SizedBox(height: 10),
                        Container(
                          width: double.infinity,
                          constraints: const BoxConstraints(maxHeight: 200),
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: tokens.surfaceSubtleBg,
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: SingleChildScrollView(
                            child: Text(
                              update.notes,
                              style: TextStyle(
                                fontSize: 12.5,
                                height: 1.45,
                                color: tokens.textPrimary,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.of(ctx).pop(),
                    child: const Text('稍后再说'),
                  ),
                  if (update.canInAppUpdate) ...[
                    TextButton(
                      onPressed: () async {
                        Navigator.of(ctx).pop();
                        final ok = await UpdateService.openReleaseUrl(
                          update.releaseUrl,
                        );
                        if (!ok && mounted) {
                          await Clipboard.setData(
                            ClipboardData(text: update.releaseUrl),
                          );
                          if (!mounted) return;
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('未能直接打开浏览器，已复制 GitHub 下载链接'),
                            ),
                          );
                        }
                      },
                      child: const Text('前往 GitHub 下载'),
                    ),
                    FilledButton(
                      onPressed: () async {
                        Navigator.of(ctx).pop();
                        if (!mounted) return;
                        await showInAppUpdateDialog(context, update);
                      },
                      child: const Text('立即下载并更新'),
                    ),
                  ] else
                    FilledButton(
                      onPressed: () async {
                        Navigator.of(ctx).pop();
                        final ok = await UpdateService.openReleaseUrl(
                          update.releaseUrl,
                        );
                        if (!ok && mounted) {
                          await Clipboard.setData(
                            ClipboardData(text: update.releaseUrl),
                          );
                          if (!mounted) return;
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(
                              content: Text('未能直接打开浏览器，已复制 GitHub 下载链接'),
                            ),
                          );
                        }
                      },
                      child: const Text('前往 GitHub 下载'),
                    ),
                ],
              );
            },
          );
        } finally {
          widget.store.clearPendingUpdateAlert();
          _showingUpdateDialog = false;
          _onStoreChanged();
        }
      });
    }
  }

  void _startForegroundTimer() {
    _foregroundTimer?.cancel();
    _foregroundTimer = Timer.periodic(const Duration(seconds: 15), (_) {
      if (widget.store.syncConfig.isConfigured) {
        if (!widget.store.isSyncing) {
          widget.store.syncNow(silent: true);
        }
      } else {
        // 纯离线用户也定时检测逻辑换日，自动刷新今日清单与小组件
        widget.store.checkDayRollover();
      }
    });
  }

  Future<void> _initWidgetLinks() async {
    final initialUri =
        await WidgetBridgeService.instance.getInitialWidgetLaunchUri();
    if (!mounted) return;
    if (initialUri != null) {
      _handleWidgetUri(initialUri);
    }
    _widgetSub = WidgetBridgeService.instance
        .widgetClickedStream()
        .listen((uri) {
      if (!mounted || uri == null) return;
      _handleWidgetUri(uri);
    });
  }

  void _handleWidgetUri(Uri uri) {
    if (uri.scheme != 'kedado') return;
    if (uri.host == 'today') {
      setState(() => _tabIndex = 0);
    } else if (uri.host == 'todos') {
      setState(() => _tabIndex = 1);
    } else if (uri.host == 'day') {
      final date = uri.queryParameters['date'];
      if (date != null && KedaDateUtils.isValidDateStr(date)) {
        widget.store.selectDate(date);
        setState(() => _tabIndex = 3);
      }
    } else if (uri.host == 'quick-add') {
      final rawDate = uri.queryParameters['date'];
      final validDate =
          (rawDate != null && KedaDateUtils.isValidDateStr(rawDate))
              ? rawDate
              : widget.store.today;
      setState(() => _tabIndex = 1);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        showModalBottomSheet<void>(
          context: context,
          isScrollControlled: true,
          useSafeArea: true,
          builder: (_) => TodoEditorSheet(
            store: widget.store,
            initialDate: validDate,
          ),
        );
      });
    }
  }

  @override
  void didChangePlatformBrightness() {
    super.didChangePlatformBrightness();
    unawaited(widget.store.refreshSystemAppearance());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _startForegroundTimer();
      unawaited(_handleAppResumed());
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive) {
      _foregroundTimer?.cancel();
    }
  }

  Future<void> _handleAppResumed() async {
    await widget.store.refreshSystemAppearance();
    await widget.store.reloadFromExternalChange(
      forceVerifySystemPending: true,
    );
    if (!mounted) return;
    if (widget.store.syncConfig.isConfigured) {
      await widget.store.syncNow(silent: true);
    } else {
      await widget.store.checkDayRollover();
    }
  }

  @override
  void dispose() {
    _nativeEventsChannel.setMethodCallHandler(null);
    widget.store.removeListener(_onStoreChanged);
    _foregroundTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _widgetSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pages = [
      DailyPage(
        store: widget.store,
        onNavigateTab: (i) => setState(() => _tabIndex = i),
      ),
      TodosPage(store: widget.store),
      SpecialDaysPage(store: widget.store),
      CalendarPage(store: widget.store),
      SettingsPage(store: widget.store),
    ];

    final isWide = MediaQuery.sizeOf(context).width >= 760;

    if (isWide) {
      return Scaffold(
        resizeToAvoidBottomInset: false,
        body: Row(
          children: [
            NavigationRail(
              selectedIndex: _tabIndex,
              onDestinationSelected: (i) => setState(() => _tabIndex = i),
              labelType: NavigationRailLabelType.all,
              destinations: const [
                NavigationRailDestination(
                  icon: Icon(Icons.task_alt_outlined),
                  selectedIcon: Icon(Icons.task_alt),
                  label: Text('每日'),
                ),
                NavigationRailDestination(
                  icon: Icon(Icons.checklist_outlined),
                  selectedIcon: Icon(Icons.checklist),
                  label: Text('待办'),
                ),
                NavigationRailDestination(
                  icon: Icon(Icons.cake_outlined),
                  selectedIcon: Icon(Icons.cake),
                  label: Text('纪念日'),
                ),
                NavigationRailDestination(
                  icon: Icon(Icons.calendar_month_outlined),
                  selectedIcon: Icon(Icons.calendar_month),
                  label: Text('日历'),
                ),
                NavigationRailDestination(
                  icon: Icon(Icons.settings_outlined),
                  selectedIcon: Icon(Icons.settings),
                  label: Text('设置'),
                ),
              ],
            ),
            const VerticalDivider(width: 1),
            Expanded(child: IndexedStack(index: _tabIndex, children: pages)),
          ],
        ),
      );
    }

    return Scaffold(
      resizeToAvoidBottomInset: false,
      body: IndexedStack(index: _tabIndex, children: pages),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tabIndex,
        onDestinationSelected: (i) => setState(() => _tabIndex = i),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.task_alt_outlined),
            selectedIcon: Icon(Icons.task_alt),
            label: '每日',
          ),
          NavigationDestination(
            icon: Icon(Icons.checklist_outlined),
            selectedIcon: Icon(Icons.checklist),
            label: '待办',
          ),
          NavigationDestination(
            icon: Icon(Icons.cake_outlined),
            selectedIcon: Icon(Icons.cake),
            label: '纪念日',
          ),
          NavigationDestination(
            icon: Icon(Icons.calendar_month_outlined),
            selectedIcon: Icon(Icons.calendar_month),
            label: '日历',
          ),
          NavigationDestination(
            icon: Icon(Icons.settings_outlined),
            selectedIcon: Icon(Icons.settings),
            label: '设置',
          ),
        ],
      ),
    );
  }
}
