import 'dart:async';

import 'package:flutter/foundation.dart';

import '/custom_code/actions/index.dart' as actions;
import 'reference_links.dart';

/// The answer to one read: the item, or null when the read failed.
typedef ReferenceLookup = ({Map<String, dynamic>? item});

/// The items in-app links point at, read once and shared by every link to the
/// same one.
class ReferenceItems {
  ReferenceItems._();
  static final ReferenceItems instance = ReferenceItems._();

  static const Duration _freshFor = Duration(minutes: 5);

  final Map<ReferenceTarget, _Entry> _entries = {};

  _Entry _entry(ReferenceTarget target) => _entries.putIfAbsent(target, _Entry.new);

  /// [target] as last read, null until the first answer. Reads it again when
  /// the copy has aged.
  ValueListenable<ReferenceLookup?> watch(ReferenceTarget target) {
    final entry = _entry(target);
    final readAt = entry.readAt;
    if (readAt == null || DateTime.now().difference(readAt) > _freshFor) unawaited(refresh(target));
    return entry.lookup;
  }

  Future<Map<String, dynamic>?> read(ReferenceTarget target) async => _entry(target).lookup.value?.item ?? await refresh(target);

  Future<Map<String, dynamic>?> refresh(ReferenceTarget target) {
    final entry = _entry(target);
    return entry.pending ??= _fetch(target).then((item) {
      entry
        ..pending = null
        ..readAt = DateTime.now()
        ..lookup.value = (item: item);
      return item;
    });
  }

  void clear() => _entries.clear();

  static Future<Map<String, dynamic>?> _fetch(ReferenceTarget target) async {
    switch (target.kind) {
      case ReferenceKind.task:
        return actions.apiGetTask(target.id);
      case ReferenceKind.automation:
        return actions.apiGetAutomation(target.id);
      case ReferenceKind.session:
        final session = await actions.apiGetInstanceById(target.id, messageLimit: 0);
        return session is Map ? Map<String, dynamic>.from(session) : null;
    }
  }
}

class _Entry {
  final ValueNotifier<ReferenceLookup?> lookup = ValueNotifier(null);
  DateTime? readAt;
  Future<Map<String, dynamic>?>? pending;
}
