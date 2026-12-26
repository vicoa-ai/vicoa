/// More messages than this at once is history catching up, not a reply arriving.
const int _maxArriving = 3;

/// The ids that just arrived at the end of the transcript: what follows the last
/// message it already had. Older history loaded above, and a transcript loaded
/// for the first time, are not arrivals.
List<String> arrivedMessageIds(Set<String> known, List<String> current) {
  final last = current.lastIndexWhere(known.contains);
  if (last == -1 || current.length - 1 - last > _maxArriving) return const [];
  return current.sublist(last + 1);
}
