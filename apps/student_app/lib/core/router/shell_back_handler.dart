import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class HomeExitWindow {
  DateTime? _firstPress;

  bool press(DateTime now) {
    final first = _firstPress;
    if (first != null &&
        !now.isBefore(first) &&
        now.difference(first) <= const Duration(seconds: 2)) {
      reset();
      return true;
    }
    _firstPress = now;
    return false;
  }

  void reset() => _firstPress = null;
}

class ShellBackHandler extends StatefulWidget {
  const ShellBackHandler({
    super.key,
    required this.isHome,
    required this.goHome,
    required this.child,
    this.navigation,
  });

  final bool isHome;
  final VoidCallback goHome;
  final Widget child;
  final Listenable? navigation;

  @override
  State<ShellBackHandler> createState() => _ShellBackHandlerState();
}

class _ShellBackHandlerState extends State<ShellBackHandler> {
  final _exit = HomeExitWindow();

  @override
  void initState() {
    super.initState();
    widget.navigation?.addListener(_exit.reset);
  }

  @override
  void didUpdateWidget(covariant ShellBackHandler oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.isHome != widget.isHome) _exit.reset();
    if (oldWidget.navigation != widget.navigation) {
      oldWidget.navigation?.removeListener(_exit.reset);
      widget.navigation?.addListener(_exit.reset);
    }
  }

  @override
  void dispose() {
    widget.navigation?.removeListener(_exit.reset);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (didPop || ModalRoute.isCurrentOf(context) == false) return;
          final messenger = ScaffoldMessenger.of(context);
          if (!widget.isHome) {
            _exit.reset();
            messenger.hideCurrentSnackBar();
            widget.goHome();
          } else if (_exit.press(DateTime.now())) {
            messenger.hideCurrentSnackBar();
            SystemNavigator.pop();
          } else {
            messenger.hideCurrentSnackBar();
            messenger.showSnackBar(const SnackBar(
              duration: Duration(seconds: 2),
              content: Text('Press back again to exit Captain Campus.'),
            ));
          }
        },
        child: widget.child,
      );
}
