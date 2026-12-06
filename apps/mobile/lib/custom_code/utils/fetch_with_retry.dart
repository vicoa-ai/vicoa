/// Runs [fetch] up to [attempts] times, waiting [backoff] times the attempt
/// number between tries, and rethrows the last failure when none succeeds.
///
/// Meant for a page's first load, which can briefly fail on a cold start (the
/// sign-in token still refreshing, the network coming up) when the page was
/// opened straight from a push notification. An error that [isFinal] accepts,
/// such as a 404, is rethrown at once: retrying cannot change it.
Future<T> fetchWithRetry<T>(
  Future<T> Function() fetch, {
  int attempts = 3,
  Duration backoff = const Duration(milliseconds: 500),
  bool Function(Object error)? isFinal,
}) async {
  for (var attempt = 1;; attempt++) {
    try {
      return await fetch();
    } catch (error) {
      if (attempt >= attempts || (isFinal?.call(error) ?? false)) rethrow;
    }
    await Future.delayed(backoff * attempt);
  }
}
