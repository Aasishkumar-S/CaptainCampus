import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';

import '../../data/auth_feedback.dart';

class ResetPasswordDialog extends StatefulWidget {
  const ResetPasswordDialog({
    super.key,
    required this.initialEmail,
    required this.sendReset,
  });

  final String initialEmail;
  final Future<void> Function(String email) sendReset;

  @override
  State<ResetPasswordDialog> createState() => _ResetPasswordDialogState();
}

class _ResetPasswordDialogState extends State<ResetPasswordDialog> {
  final _form = GlobalKey<FormState>();
  late final _email = TextEditingController(text: widget.initialEmail);
  bool _sending = false;
  bool _complete = false;
  String? _error;

  Future<void> _submit() async {
    if (_sending || !_form.currentState!.validate()) return;
    FocusScope.of(context).unfocus();
    setState(() {
      _sending = true;
      _error = null;
    });
    String? error;
    try {
      await widget.sendReset(_email.text.trim());
    } catch (failure) {
      if (failure is! FirebaseAuthException ||
          failure.code != 'user-not-found') {
        error = studentAuthMessage(failure);
      }
    }
    if (!mounted) return;
    setState(() {
      _sending = false;
      _error = error;
      _complete = error == null;
    });
  }

  @override
  void dispose() {
    _email.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: !_sending,
      child: AlertDialog(
        scrollable: true,
        title: const Text('Reset password'),
        content: _complete
            ? const Text(
                'If an account exists for this email, password reset instructions will be sent.')
            : Form(
                key: _form,
                child: TextFormField(
                  controller: _email,
                  enabled: !_sending,
                  keyboardType: TextInputType.emailAddress,
                  decoration: InputDecoration(
                      labelText: 'Email address',
                      errorText: _error,
                      errorMaxLines: 3),
                  validator: validateStudentEmail,
                  onFieldSubmitted: (_) => _submit(),
                ),
              ),
        actions: [
          TextButton(
            onPressed: _sending ? null : () => Navigator.of(context).pop(),
            child: Text(_complete ? 'Done' : 'Cancel'),
          ),
          if (!_complete)
            FilledButton(
              onPressed: _sending ? null : _submit,
              child: Text(_sending ? 'Sending…' : 'Send reset email'),
            ),
        ],
      ),
    );
  }
}
