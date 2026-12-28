import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:vicoa/components/principal_avatar/principal_avatar.dart';

Future<BorderRadiusGeometry> _corners(WidgetTester tester, PrincipalType type) async {
  await tester.pumpWidget(MaterialApp(
    home: Center(child: PrincipalAvatar(type: type, id: 'p-1', name: 'Mei', size: PrincipalAvatarSize.md)),
  ));
  return tester.widget<ClipRRect>(find.byType(ClipRRect)).borderRadius;
}

void main() {
  testWidgets('an agent is a rounded square', (tester) async {
    expect(await _corners(tester, PrincipalType.agent), BorderRadius.circular(32 * 0.28));
  });

  testWidgets('a person and a team are circles', (tester) async {
    expect(await _corners(tester, PrincipalType.user), BorderRadius.circular(16));
    expect(await _corners(tester, PrincipalType.team), BorderRadius.circular(16));
  });
}
