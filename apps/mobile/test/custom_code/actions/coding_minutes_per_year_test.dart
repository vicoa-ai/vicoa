import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:vicoa/app_state.dart';
import 'package:vicoa/backend/schema/structs/index.dart';
import 'package:vicoa/custom_code/actions/coding_minutes_per_year.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  SurveyStruct survey(String question, List<String> answers) =>
      SurveyStruct(question: question, options: answers, answers: answers);

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await FFAppState().initializePersistedState();
  });

  test('reads the daily-time answer wherever the question sits', () async {
    final dailyTime = survey('How long do you\ncode with AI daily?', ['4–8 hours']);
    final other = survey('Which best describes you?', ['Developer']);

    for (final surveys in [
      [dailyTime],
      [other, other, other, dailyTime],
      [other, other, other, other, dailyTime],
    ]) {
      FFAppState().surveys = surveys;
      expect(await codingMinutesPerYear(), 6 * 60 * 365);
    }
  });

  test('counts one hour a day when the question was skipped', () async {
    FFAppState().surveys = [survey('How long do you\ncode with AI daily?', [])];
    expect(await codingMinutesPerYear(), 60 * 365);

    FFAppState().surveys = [];
    expect(await codingMinutesPerYear(), 60 * 365);
  });
}
