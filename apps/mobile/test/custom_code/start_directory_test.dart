import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/machine_utils.dart';

void main() {
  test('isLaunchFolder: roots and Windows program folders', () {
    for (final path in [
      '/',
      r'C:\',
      'C:/',
      r'C:\Windows\System32',
      r'C:\Program Files (x86)\Vicoa',
      r'C:\Users\ada\AppData\Local\Programs\Vicoa',
      r'~\AppData\Local\Programs\Vicoa',
    ]) {
      expect(isLaunchFolder(path), isTrue, reason: path);
    }
    for (final path in ['~', '~/', '/Users/ada', '/opt/app', r'C:\Users\ada\code\app', r'C:\windows-tools']) {
      expect(isLaunchFolder(path), isFalse, reason: path);
    }
  });

  group('recentDirectoriesOf', () {
    test('drops launch folders and keeps the order of the rest', () {
      expect(
        recentDirectoriesOf({
          'machine_id': 'a',
          'recent_directories': ['/', '~/code/b', '~/code/a'],
        }),
        ['~/code/b', '~/code/a'],
      );
    });

    test('reads the metadata of a live machine row', () {
      expect(
        recentDirectoriesOf({
          'id': 'a',
          'machine_metadata': {
            'recent_directories': ['/', '~/code/a'],
          },
        }),
        ['~/code/a'],
      );
    });

    test('is empty when nothing was reported', () {
      expect(recentDirectoriesOf(null), isEmpty);
      expect(recentDirectoriesOf({'machine_id': 'a'}), isEmpty);
    });
  });
}
