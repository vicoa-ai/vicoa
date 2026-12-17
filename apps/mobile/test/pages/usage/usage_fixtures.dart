import 'package:vicoa/pages/agent_chat/components/chat_usage_indicator.dart';

Map<String, dynamic> machine(
  String id, {
  String? name,
  List<String> agents = const ['claude'],
  List<String> capabilities = const ['provider-usage'],
  DateTime? heartbeat,
}) =>
    {
      'machine_id': id,
      'display_name': name ?? id,
      'last_heartbeat_at': (heartbeat ?? DateTime.now()).toUtc().toIso8601String(),
      'metadata': {
        'available_agents': {for (final a in agents) a: true},
        'capabilities': capabilities,
      },
    };

Map<String, dynamic> windowJson(String id, double pct, {String? label, String? resetsAt}) =>
    {'id': id, 'label': label ?? {'session': 'Session', 'weekly': 'Weekly'}[id] ?? id, 'used_pct': pct, 'resets_at': resetsAt};

Map<String, dynamic> answer(Map<String, double> windows, {String? key, String? label, String? plan}) => {
      'limits': {
        'windows': [for (final e in windows.entries) windowJson(e.key, e.value)],
      },
      if (key != null || label != null || plan != null) 'account': {'key': key, 'label': label, 'plan': plan},
    };

/// Daemons that answer from [answers], `machine:provider` to the RPC result; a
/// machine with no entry is unreachable.
class FakeDaemons {
  final Map<String, Map<String, dynamic>> answers = {};
  final List<String> asked = [];

  UsageRpcCaller get call => (machineId, method, params) async {
        final key = '$machineId:${params['provider']}';
        asked.add(key);
        final found = answers[key];
        if (found == null) throw Exception('target_disconnected');
        return found;
      };
}
