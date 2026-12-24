import 'package:flutter_test/flutter_test.dart';

import 'package:vicoa/components/agent_type_icon/agent_type_icon_widget.dart';
import 'package:vicoa/constants/welcome_demo_session.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('the sample session carries Vicoa\'s own name and mark', () {
    expect(buildWelcomeDemoInstance()['agent_type_name'], 'Vicoa');
    expect(agentTypeHasLogo(kWelcomeDemoAgentName), isTrue);
  });
}
