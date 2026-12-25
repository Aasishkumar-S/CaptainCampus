import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import '../../../../core/network/api_client.dart';
import '../../../../core/network/transit_contract.dart';

class CampusSupport {
  const CampusSupport({this.policy, this.email, this.phone});
  final Uri? policy;
  final String? email, phone;

  factory CampusSupport.fromJson(Map<String, dynamic> json) {
    final policy = Uri.tryParse(json['privacyUrl'] as String? ?? '');
    final email = json['email'] as String?;
    final phone = json['phone'] as String?;
    return CampusSupport(
      policy: policy != null &&
              policy.scheme == 'https' &&
              policy.host.isNotEmpty &&
              policy.userInfo.isEmpty
          ? policy
          : null,
      email:
          email != null && RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(email)
              ? email
              : null,
      phone: phone != null && RegExp(r'^\+?[0-9(). -]{6,25}$').hasMatch(phone)
          ? phone
          : null,
    );
  }
}

final campusSupportProvider =
    FutureProvider.autoDispose<CampusSupport>((ref) async {
  final response = await ref.watch(apiClientProvider).getCampusSupport();
  return CampusSupport.fromJson(transitObject(transitData(response)));
});

class CampusInformationScreen extends ConsumerWidget {
  const CampusInformationScreen({super.key, required this.isPrivacy});
  final bool isPrivacy;

  Future<void> _open(BuildContext context, Uri uri) async {
    try {
      if (await launchUrl(uri, mode: LaunchMode.externalApplication)) return;
    } catch (_) {}
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('This action could not be opened on your device.'),
      ));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final result = ref.watch(campusSupportProvider);
    final heading = Theme.of(context).textTheme.titleMedium;
    return Scaffold(
      appBar: AppBar(
          title: Text(isPrivacy ? 'Privacy Information' : 'College Support')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          if (isPrivacy) ...[
            const Text('Provisional information for institutional review.'),
            const SizedBox(height: 16),
            Text('Student accounts and preferences', style: heading),
            const Text(
                'Captain Campus uses Firebase sign-in and stores student profile details, boarding preferences, notification settings and read status. Favorites and navigation history are stored on this device for the signed-in account.'),
            const SizedBox(height: 16),
            Text('Bus telemetry and your location', style: heading),
            const Text(
                'Registered bus trackers send shuttle coordinates and telemetry timestamps. Your device location is separate. The map uses it when you request your position. Missed Bus Assistant sends your current coordinates to the Captain Campus backend when you choose to share them for nearby pickup suggestions.'),
            const SizedBox(height: 16),
            Text('Push notifications', style: heading),
            const Text(
                'Push registration requires your account consent and the Android notification permission. The app associates an enabled installation with your account so Firebase Cloud Messaging can deliver generic alerts. You can change your consent in Notification Preferences.'),
            const SizedBox(height: 16),
          ],
          result.when(
            loading: () => const Center(child: CircularProgressIndicator()),
            error: (_, __) =>
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text(
                  'The published college information could not be loaded.'),
              TextButton(
                  onPressed: () => ref.invalidate(campusSupportProvider),
                  child: const Text('Retry')),
            ]),
            data: (data) {
              if (isPrivacy) {
                final uri = data.policy;
                return uri == null
                    ? const Text(
                        'The college has not provided an official privacy policy link.')
                    : OutlinedButton.icon(
                        onPressed: () => _open(context, uri),
                        icon: const Icon(Icons.open_in_new),
                        label: const Text('Open official privacy policy'),
                      );
              }
              final email = data.email;
              final phone = data.phone;
              if (email == null && phone == null) {
                return const Text(
                    'Official college support contacts are unavailable.');
              }
              return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (email != null)
                      ListTile(
                        leading: const Icon(Icons.email_outlined),
                        title: const Text('Email college support'),
                        subtitle: Text(email),
                        onTap: () =>
                            _open(context, Uri(scheme: 'mailto', path: email)),
                      ),
                    if (phone != null)
                      ListTile(
                        leading: const Icon(Icons.phone_outlined),
                        title: const Text('Call college support'),
                        subtitle: Text(phone),
                        onTap: () => _open(
                            context,
                            Uri(
                                scheme: 'tel',
                                path: phone.replaceAll(RegExp(r'[^\d+]'), ''))),
                      ),
                  ]);
            },
          ),
        ],
      ),
    );
  }
}
