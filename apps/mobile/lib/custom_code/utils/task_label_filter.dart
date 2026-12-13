/// The Tasks list's Labels filter; mirrors the web's task-views.ts
/// (`labelFilterOptions`, `activeLabelFilter`, `taskMatchesLabels`).
library;

import 'task_utils.dart' as tutils;

/// Labels the filter offers: the viewer's own [vocabulary] plus any label
/// already on one of [tasks]. A board someone else shared carries that
/// person's labels, which `GET /task-labels` does not return. One entry per
/// label id (the vocabulary's copy first), sorted by name.
List<dynamic> taskLabelFilterOptions(List<dynamic> vocabulary, List<dynamic> tasks) {
  final byId = <String, dynamic>{};
  void add(dynamic label) {
    final id = tutils.labelId(label);
    if (id.isNotEmpty) byId.putIfAbsent(id, () => label);
  }

  vocabulary.forEach(add);
  for (final t in tasks) {
    tutils.taskLabels(t).forEach(add);
  }
  return byId.values.toList()
    ..sort((a, b) => tutils.labelName(a).toLowerCase().compareTo(tutils.labelName(b).toLowerCase()));
}

/// The picked ids narrowed to labels still among [options]. A label deleted
/// after it was picked would otherwise leave the list matching nothing, with no
/// row in the panel to unpick it.
Set<String> activeTaskLabelFilter(Iterable<String> picked, List<dynamic> options) {
  final known = options.map(tutils.labelId).toSet();
  return picked.where(known.contains).toSet();
}

/// Whether [t] carries any of the [active] labels (none active keeps all).
bool taskMatchesLabels(dynamic t, Set<String> active) {
  if (active.isEmpty) return true;
  return tutils.taskLabels(t).any((l) => active.contains(tutils.labelId(l)));
}
