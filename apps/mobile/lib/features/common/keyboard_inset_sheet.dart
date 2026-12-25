import 'package:material_ui/material_ui.dart';

/// 隔离键盘高度（viewInsets.bottom）变化的轻量容器：
/// 仅在键盘弹起/收起动画时更新外层 Padding，内部表单 child 不会每帧重建，
/// 彻底解决 120Hz 高刷屏设备弹出输入法掉帧问题。
class KeyboardInsetSheet extends StatelessWidget {
  const KeyboardInsetSheet({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.viewInsetsOf(context).bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + bottomInset),
      child: child,
    );
  }
}

/// 等待 BottomSheet 入场动画结束后再自动聚焦输入框，避免弹窗滑入动画与系统输入法弹出动画互踩卡顿。
void focusAfterRouteTransition(BuildContext context, FocusNode focusNode) {
  WidgetsBinding.instance.addPostFrameCallback((_) {
    if (!context.mounted) return;
    final route = ModalRoute.of(context);
    final anim = route?.animation;
    if (anim == null || anim.status == AnimationStatus.completed) {
      if (focusNode.canRequestFocus) focusNode.requestFocus();
      return;
    }
    void listener(AnimationStatus status) {
      if (status == AnimationStatus.completed) {
        anim.removeStatusListener(listener);
        if (context.mounted && focusNode.canRequestFocus) {
          focusNode.requestFocus();
        }
      }
    }

    anim.addStatusListener(listener);
  });
}
