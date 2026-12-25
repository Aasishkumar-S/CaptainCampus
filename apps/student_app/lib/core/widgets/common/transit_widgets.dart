import 'package:flutter/material.dart';
import '../../network/transit_contract.dart';

class TransitFailure extends StatelessWidget {
  const TransitFailure(this.error, this.retry, {super.key});
  final Object error;
  final VoidCallback retry;
  @override
  Widget build(BuildContext context) => Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(transitError(error), textAlign: TextAlign.center),
          TextButton(onPressed: retry, child: const Text('Retry')),
        ],
      );
}

String localTransitTime(DateTime time) {
  final value = time.toLocal();
  final minutes = value.minute.toString().padLeft(2, '0');
  return '${value.day}/${value.month} ${value.hour}:$minutes';
}
