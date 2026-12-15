import 'package:flutter_test/flutter_test.dart';
import 'package:vicoa/custom_code/utils/reference_links.dart';

const id = '0f8fad5b-d9cb-469f-a165-70867728950e';

void main() {
  group('parseReferenceHref', () {
    test('names the task, session or automation a link points at', () {
      expect(parseReferenceHref('/dashboard/tasks/$id'), (kind: ReferenceKind.task, id: id));
      expect(parseReferenceHref('/dashboard/sessions/$id'), (kind: ReferenceKind.session, id: id));
      expect(parseReferenceHref('/dashboard/automation?automation=$id'), (kind: ReferenceKind.automation, id: id));
    });

    test('ignores case and answers with the id the API uses', () {
      expect(parseReferenceHref('/Dashboard/Tasks/${id.toUpperCase()}'), (kind: ReferenceKind.task, id: id));
    });

    for (final href in [
      '/dashboard/tasks/42',
      '/dashboard/tasks/VIC-42',
      'https://vicoa.ai/dashboard/tasks/$id',
      '/dashboard/automation?automation=$id&x=1',
      '/dashboard/automation/$id',
      '/dashboard/settings',
      '/dashboard/tasks/$id/edit',
      '/dashboard/sessions/$id#top',
      '/dashboard/tasks/$id\n',
      ' /dashboard/tasks/$id',
      'dashboard/tasks/$id',
      '',
    ]) {
      test('is null for ${href.replaceAll('\n', r'\n')}', () => expect(parseReferenceHref(href), isNull));
    }
  });
}
