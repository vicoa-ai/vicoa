/// The control tokens the clients append to user messages: a sentence for the
/// transcript, then the JSON the agent's runner acts on, as in
/// `Stop current task. {"type":"control","setting":"interrupt"}`.
library;

import 'dart:convert';

import 'session_messages.dart' show opensWithSessionHeader;

final RegExp controlTokenRegex = RegExp(r'\{\s*"type"\s*:\s*"control"[^}]*\}', caseSensitive: false);

/// Every token in [content], wherever it stands.
List<Map<dynamic, dynamic>> controlTokensIn(String content) {
  final tokens = <Map<dynamic, dynamic>>[];
  for (final match in controlTokenRegex.allMatches(content)) {
    try {
      final token = jsonDecode(match.group(0)!);
      if (token is Map && token['type'] == 'control') tokens.add(token);
    } on FormatException {
      continue;
    }
  }
  return tokens;
}

/// The tokens of [content] when it is a control message, else none. Prose that
/// quotes a token has text after it, and is ordinary input.
List<Map<dynamic, dynamic>> controlTokensOf(String content) {
  if (opensWithSessionHeader(content)) return const [];
  final start = content.indexOf(controlTokenRegex);
  if (start < 0) return const [];
  final tail = content.substring(start);
  return tail.replaceAll(controlTokenRegex, '').trim().isEmpty ? controlTokensIn(tail) : const [];
}

bool isControlEnvelope(String content) => controlTokensOf(content).isNotEmpty;
