import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../../core/theme/app_colors.dart';
import '../../../../core/widgets/common/custom_snackbar.dart';
import '../../../auth/presentation/providers/auth_provider.dart';
import '../../../buses/presentation/providers/bus_providers.dart';

class ProfileScreen extends ConsumerWidget {
  const ProfileScreen({super.key});

  void _showSignOutDialog(BuildContext context, WidgetRef ref) {
    showDialog(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Sign Out'),
        content: const Text(
          'Are you sure you want to sign out of Captain Campus?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(),
            child: const Text('Cancel'),
          ),
          ElevatedButton(
            style: ElevatedButton.styleFrom(
              backgroundColor: AppColors.error,
              foregroundColor: Colors.white,
              minimumSize: const Size(100, 40),
            ),
            onPressed: () async {
              Navigator.of(ctx).pop();
              final signedOut =
                  await ref.read(authControllerProvider.notifier).signOut();
              if (context.mounted) {
                if (signedOut) {
                  CustomSnackBar.showInfo(context, 'Signed out successfully.');
                } else {
                  CustomSnackBar.showError(
                      context, 'Could not sign out. Please try again.');
                }
              }
            },
            child: const Text('Sign Out'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final userProfileAsync = ref.watch(userProfileProvider);
    final user = ref.watch(authStateProvider).value;
    final preferredStopId = userProfileAsync.value?.preferredStopId;
    final preferredStop = preferredStopId == null
        ? null
        : ref.watch(stopDetailsProvider(preferredStopId));

    final displayName =
        userProfileAsync.value?.name ?? user?.displayName ?? 'Campus Student';
    final email =
        userProfileAsync.value?.email ?? user?.email ?? 'Email unavailable';
    final studentId = userProfileAsync.value?.studentId;
    final role = userProfileAsync.value?.role.toUpperCase() ?? 'STUDENT';

    final initials = displayName
        .trim()
        .split(RegExp(r'\s+'))
        .where((part) => part.isNotEmpty)
        .take(2)
        .map((part) => part.characters.first.toUpperCase())
        .join();

    return Scaffold(
      appBar: AppBar(
        title: const Text('My Profile'),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 20.0, vertical: 16.0),
        child: Column(
          children: [
            // User Header Card
            Card(
              child: Padding(
                padding: const EdgeInsets.all(20.0),
                child: Column(
                  children: [
                    CircleAvatar(
                      radius: 42,
                      backgroundColor: AppColors.primary,
                      child: Text(
                        initials.isEmpty ? 'ST' : initials,
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 28,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Text(
                      displayName,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 20,
                        fontWeight: FontWeight.bold,
                        color: AppColors.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      email,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 14,
                        color: AppColors.textSecondary,
                      ),
                    ),
                    const SizedBox(height: 10),
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.primaryContainer,
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: Text(
                        studentId == null || studentId.isEmpty
                            ? role
                            : '$role · $studentId',
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          color: AppColors.primaryDark,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 20),

            // Profile Options
            Card(
              child: Column(
                children: [
                  ListTile(
                    leading: const Icon(Icons.pin_drop_outlined,
                        color: AppColors.primary),
                    title: const Text('Preferred Stop'),
                    subtitle: Text(preferredStop?.asData?.value.stopName ??
                        (preferredStopId == null
                            ? 'Not set'
                            : preferredStop?.isLoading == true
                                ? 'Loading preferred stop…'
                                : 'Preferred stop unavailable')),
                    trailing: const Icon(Icons.arrow_forward_ios_rounded,
                        size: 16, color: AppColors.textTertiary),
                    onTap: () {
                      context.go('/home/my-stops');
                    },
                  ),
                  const Divider(),
                  ListTile(
                    leading: const Icon(Icons.notifications_active_outlined,
                        color: AppColors.primary),
                    title: const Text('Notification Preferences'),
                    trailing: const Icon(Icons.arrow_forward_ios_rounded,
                        size: 16, color: AppColors.textTertiary),
                    onTap: () => context.push('/notification-preferences'),
                  ),
                  const Divider(),
                  ListTile(
                    leading: const Icon(Icons.privacy_tip_outlined,
                        color: AppColors.primary),
                    title: const Text('Privacy Information'),
                    trailing: const Icon(Icons.arrow_forward_ios_rounded,
                        size: 16, color: AppColors.textTertiary),
                    onTap: () => context.push('/privacy'),
                  ),
                  const Divider(),
                  ListTile(
                    leading: const Icon(Icons.support_agent_outlined,
                        color: AppColors.primary),
                    title: const Text('College Support'),
                    trailing: const Icon(Icons.arrow_forward_ios_rounded,
                        size: 16, color: AppColors.textTertiary),
                    onTap: () => context.push('/support'),
                  ),
                  const Divider(),
                  const ListTile(
                    leading: Icon(Icons.info_outline, color: AppColors.primary),
                    title: Text('App Version'),
                    subtitle: Text(
                      '1.0.0 (Build 1)',
                      style: TextStyle(
                        color: AppColors.textSecondary,
                        fontWeight: FontWeight.w500,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 28),

            // Sign Out Button
            OutlinedButton.icon(
              onPressed: () => _showSignOutDialog(context, ref),
              icon: const Icon(Icons.logout_rounded, color: AppColors.error),
              label: const Text(
                'Sign Out',
                style: TextStyle(
                  color: AppColors.error,
                  fontWeight: FontWeight.w700,
                ),
              ),
              style: OutlinedButton.styleFrom(
                side: const BorderSide(color: AppColors.error, width: 1.5),
              ),
            ),
            const SizedBox(height: 20),
          ],
        ),
      ),
    );
  }
}
