import 'dart:async';
import 'package:flutter/material.dart';
import '/backend/schema/structs/index.dart';
import '/custom_code/actions/index.dart' as actions;
import 'package:shared_preferences/shared_preferences.dart';
import 'flutter_flow/flutter_flow_util.dart';

class FFAppState extends ChangeNotifier {
  static FFAppState _instance = FFAppState._internal();

  factory FFAppState() {
    return _instance;
  }

  FFAppState._internal();

  static void reset() {
    _instance = FFAppState._internal();
  }

  Future initializePersistedState() async {
    prefs = await SharedPreferences.getInstance();
    _safeInit(() {
      if (prefs.containsKey('ff_setting')) {
        try {
          final serializedData = prefs.getString('ff_setting') ?? '{}';
          _setting =
              SettingStruct.fromSerializableMap(jsonDecode(serializedData));
        } catch (e) {
          print("Can't decode persisted data type. Error: $e.");
        }
      }
    });
    _safeInit(() {
      if (prefs.containsKey('ff_user')) {
        try {
          final serializedData = prefs.getString('ff_user') ?? '{}';
          _user = UserStruct.fromSerializableMap(jsonDecode(serializedData));
        } catch (e) {
          print("Can't decode persisted data type. Error: $e.");
        }
      }
    });
    _safeInit(() {
      _surveys = LoggableList(
        prefs
                .getStringList('ff_surveys')
                ?.map((x) {
                  try {
                    return SurveyStruct.fromSerializableMap(jsonDecode(x));
                  } catch (e) {
                    print("Can't decode persisted data type. Error: $e.");
                    return null;
                  }
                })
                .withoutNulls
                .toList() ??
            _surveys,
      );
    });
    _safeInit(() {
      _appVersion = prefs.getString('ff_appVersion') ?? _appVersion;
    });
    _safeInit(() {
      if (prefs.containsKey('ff_credit')) {
        try {
          final serializedData = prefs.getString('ff_credit') ?? '{}';
          _credit =
              CreditStruct.fromSerializableMap(jsonDecode(serializedData));
        } catch (e) {
          print("Can't decode persisted data type. Error: $e.");
        }
      }
    });
    _safeInit(() {
      _creditTransactions = LoggableList(
        prefs
                .getStringList('ff_creditTransactions')
                ?.map((x) {
                  try {
                    return CreditTransactionStruct.fromSerializableMap(
                        jsonDecode(x));
                  } catch (e) {
                    print("Can't decode persisted data type. Error: $e.");
                    return null;
                  }
                })
                .withoutNulls
                .toList() ??
            _creditTransactions,
      );
    });
    _safeInit(() {
      final draftMessagesJson = prefs.getString('ff_chatDraftMessages') ?? '{}';
      try {
        final decoded = jsonDecode(draftMessagesJson) as Map<String, dynamic>;
        _chatDraftMessages = decoded.map((key, value) => MapEntry(key, value.toString()));
      } catch (e) {
        print("Can't decode chat draft messages. Error: $e.");
        _chatDraftMessages = {};
      }
    });
    _safeInit(() {
      final annotationsJson = prefs.getString('ff_chatAnnotations') ?? '{}';
      try {
        _chatAnnotations = Map<String, dynamic>.from(jsonDecode(annotationsJson) as Map);
      } catch (e) {
        debugPrint("Can't decode chat annotations. Error: $e.");
        _chatAnnotations = {};
      }
    });
    _safeInit(() {
      final pickedJson = prefs.getString('ff_chatPickedSettings') ?? '{}';
      try {
        _chatPickedSettings = Map<String, dynamic>.from(jsonDecode(pickedJson) as Map);
      } catch (e) {
        debugPrint("Can't decode picked chat settings. Error: $e.");
        _chatPickedSettings = {};
      }
    });
    _safeInit(() {
      final lastSeenIdsJson = prefs.getString('ff_lastSeenMessageIds') ?? '{}';
      try {
        final decoded = jsonDecode(lastSeenIdsJson) as Map<String, dynamic>;
        _lastSeenMessageIds = decoded.map((key, value) => MapEntry(key, value.toString()));
      } catch (e) {
        print("Can't decode last seen message IDs. Error: $e.");
        _lastSeenMessageIds = {};
      }
    });
    _safeInit(() {
      // One-time migration off the old monolithic `ff_cachedChatMessages`
      // blob: re-encoding it on every WS message arrival was blocking the UI
      // for 30–50 ms per message (3.8 MB+ for users with many chats). The
      // new ChatMessagesCache stores one file per instance and debounces
      // writes. Hand the old data over, then schedule cleanup of the prefs
      // key so it doesn't sit there forever consuming storage.
      final cachedMessagesJson =
          prefs.getString('ff_cachedChatMessages') ?? '{}';
      try {
        final decoded =
            jsonDecode(cachedMessagesJson) as Map<String, dynamic>;
        final seed = decoded.map<String, List<dynamic>>((key, value) {
          if (value is List) {
            return MapEntry(key, List<dynamic>.from(value));
          }
          return MapEntry(key, <dynamic>[]);
        });
        if (seed.isNotEmpty) {
          actions.ChatMessagesCache.instance.seedMemoryFromMap(seed);
        }
      } catch (e) {
        print("Can't decode cached chat messages. Error: $e.");
      }
      // Give the staggered per-instance flushes time to land, then drop the
      // old blob so it doesn't keep eating storage.
      Timer(const Duration(seconds: 60), () {
        prefs.remove('ff_cachedChatMessages');
      });
    });
    _safeInit(() {
      _lastWebPreviewUrl = prefs.getString('ff_lastWebPreviewUrl') ?? '';
    });
    _safeInit(() {
      _lastWebPreviewDesktopMode = prefs.getBool('ff_lastWebPreviewDesktopMode') ?? false;
    });
    _safeInit(() {
      _voiceTranscriptionLanguageTag = prefs.getString('ff_voiceTranscriptionLanguageTag') ?? _voiceTranscriptionLanguageTag;
    });
    _safeInit(() {
      _appLanguage = prefs.getString('ff_appLanguage') ?? _appLanguage;
    });
    _safeInit(() {
      _pendingDeletions = LoggableList(
        prefs
                .getStringList('ff_pendingDeletions')
                ?.map((x) {
                  try {
                    return LocalDeletionStruct.fromSerializableMap(
                        jsonDecode(x));
                  } catch (e) {
                    print("Can't decode persisted data type. Error: $e.");
                    return null;
                  }
                })
                .withoutNulls
                .toList() ??
            _pendingDeletions,
      );
    });
    _safeInit(() {
      final cachedMachinesJson = prefs.getString('ff_cachedMachines') ?? '[]';
      try {
        final decoded = jsonDecode(cachedMachinesJson);
        if (decoded is List) {
          _cachedMachines = decoded;
        }
      } catch (e) {
        print("Can't decode cached machines. Error: $e.");
        _cachedMachines = [];
      }
    });
    _safeInit(() {
      _cachedDirectories = LoggableList(
        prefs.getStringList('ff_cachedDirectories') ?? _cachedDirectories,
      );
    });
    _safeInit(() {
      final cachedInstancesJson =
          prefs.getString('ff_cachedAgentInstances') ?? '[]';
      try {
        final decoded = jsonDecode(cachedInstancesJson);
        if (decoded is List) {
          _cachedAgentInstances = decoded;
        }
      } catch (e) {
        print("Can't decode cached agent instances. Error: $e.");
        _cachedAgentInstances = [];
      }
    });
    _safeInit(() {
      final projectsJson = prefs.getString('ff_cachedProjects') ?? '[]';
      try {
        final decoded = jsonDecode(projectsJson);
        if (decoded is List) {
          _cachedProjects = decoded;
        }
      } catch (e) {
        print("Can't decode cached projects. Error: $e.");
        _cachedProjects = [];
      }
    });
    _safeInit(() {
      final branchesJson = prefs.getString('ff_cachedCheckoutBranches') ?? '{}';
      try {
        final decoded = jsonDecode(branchesJson);
        if (decoded is Map) {
          _cachedCheckoutBranches = {
            for (final e in decoded.entries)
              if (e.value is String) e.key.toString(): e.value as String,
          };
        }
      } catch (e) {
        print("Can't decode cached checkout branches. Error: $e.");
        _cachedCheckoutBranches = {};
      }
    });
    _safeInit(() {
      final prsJson = prefs.getString('ff_cachedCheckoutPullRequests') ?? '{}';
      try {
        final decoded = jsonDecode(prsJson);
        if (decoded is Map) {
          _cachedCheckoutPullRequests = Map<String, dynamic>.from(decoded);
        }
      } catch (e) {
        print("Can't decode cached checkout pull requests. Error: $e.");
        _cachedCheckoutPullRequests = {};
      }
    });
    _safeInit(() {
      final timestampStr = prefs.getString('ff_cachedAgentInstancesTimestamp');
      if (timestampStr != null) {
        try {
          _cachedAgentInstancesTimestamp = DateTime.parse(timestampStr);
        } catch (e) {
          print("Can't parse cached agent instances timestamp. Error: $e.");
          _cachedAgentInstancesTimestamp = null;
        }
      }
    });
    _safeInit(() {
      final cachedAgentsJson = prefs.getString('ff_cachedAgents') ?? '[]';
      try {
        final decoded = jsonDecode(cachedAgentsJson);
        if (decoded is List) {
          _cachedAgents = decoded;
        }
      } catch (e) {
        print("Can't decode cached agents. Error: $e.");
        _cachedAgents = [];
      }
    });
    _safeInit(() {
      final timestampStr = prefs.getString('ff_cachedAgentsTimestamp');
      if (timestampStr != null) {
        try {
          _cachedAgentsTimestamp = DateTime.parse(timestampStr);
        } catch (e) {
          print("Can't parse cached agents timestamp. Error: $e.");
          _cachedAgentsTimestamp = null;
        }
      }
    });
    _safeInit(() {
      final timestampStr = prefs.getString('ff_cachedMachinesTimestamp');
      if (timestampStr != null) {
        try {
          _cachedMachinesTimestamp = DateTime.parse(timestampStr);
        } catch (e) {
          print("Can't parse cached machines timestamp. Error: $e.");
          _cachedMachinesTimestamp = null;
        }
      }
    });
    _safeInit(() {
      final json = prefs.getString('ff_userPreferences');
      if (json != null) {
        try {
          _userPreferences = UserPreferences.fromJson(jsonDecode(json) as Map<String, dynamic>);
        } catch (e) {
          print("Can't decode userPreferences. Error: $e.");
        }
      } else {
        // Migrate from legacy flat keys
        _userPreferences = UserPreferences(
          newSessionMachineId: prefs.getString('ff_lastSelectedMachineId'),
          newSessionAgentType: prefs.getString('ff_lastSelectedAgentType'),
        );
      }
    });
    _safeInit(() {
      final json = prefs.getString('ff_analyticsFlags');
      if (json != null) {
        try {
          _analyticsFlags = AnalyticsFlags.fromJson(jsonDecode(json) as Map<String, dynamic>);
        } catch (e) {
          print("Can't decode analyticsFlags. Error: $e.");
        }
      }
    });
    _safeInit(() {
      _gettingStartedDismissed = prefs.getBool('ff_gettingStartedDismissed') ?? false;
    });
    _safeInit(() {
      _gettingStartedCollapsed = prefs.getBool('ff_gettingStartedCollapsed') ?? false;
    });
    _safeInit(() {
      _gettingStartedActivated = prefs.getBool('ff_gettingStartedActivated') ?? false;
    });
    _safeInit(() {
      _githubStarClaimed = prefs.getBool('ff_githubStarClaimed') ?? false;
    });
    _safeInit(() {
      _openSourceCardDismissed =
          prefs.getBool('ff_openSourceCardDismissed') ?? false;
    });
  }

  void update(VoidCallback callback) {
    callback();
    notifyListeners();
  }

  late SharedPreferences prefs;

  SettingStruct _setting =
      SettingStruct.fromSerializableMap(jsonDecode('{\"freePerMonth\":\"2\"}'));
  SettingStruct get setting => _setting?..logger = () => debugLogAppState(this);
  set setting(SettingStruct value) {
    _setting = value;
    prefs.setString('ff_setting', value.serialize());
    debugLogAppState(this);
  }

  void updateSettingStruct(Function(SettingStruct) updateFn) {
    updateFn(_setting);
    prefs.setString('ff_setting', _setting.serialize());
    debugLogAppState(this);
  }

  UserStruct _user = UserStruct();
  UserStruct get user => _user?..logger = () => debugLogAppState(this);
  set user(UserStruct value) {
    _user = value;
    prefs.setString('ff_user', value.serialize());
    debugLogAppState(this);
  }

  void updateUserStruct(Function(UserStruct) updateFn) {
    updateFn(_user);
    prefs.setString('ff_user', _user.serialize());
    debugLogAppState(this);
  }

  late LoggableList<SurveyStruct> _surveys = LoggableList([]);
  List<SurveyStruct> get surveys =>
      _surveys?..logger = () => debugLogAppState(this);
  set surveys(List<SurveyStruct> value) {
    if (value != null) {
      _surveys = LoggableList(value);
    }

    prefs.setStringList('ff_surveys', value.map((x) => x.serialize()).toList());
    debugLogAppState(this);
  }

  void addToSurveys(SurveyStruct value) {
    surveys.add(value);
    prefs.setStringList(
        'ff_surveys', _surveys.map((x) => x.serialize()).toList());
  }

  void removeFromSurveys(SurveyStruct value) {
    surveys.remove(value);
    prefs.setStringList(
        'ff_surveys', _surveys.map((x) => x.serialize()).toList());
  }

  void removeAtIndexFromSurveys(int index) {
    surveys.removeAt(index);
    prefs.setStringList(
        'ff_surveys', _surveys.map((x) => x.serialize()).toList());
  }

  void updateSurveysAtIndex(
    int index,
    SurveyStruct Function(SurveyStruct) updateFn,
  ) {
    surveys[index] = updateFn(_surveys[index]);
    prefs.setStringList(
        'ff_surveys', _surveys.map((x) => x.serialize()).toList());
  }

  void insertAtIndexInSurveys(int index, SurveyStruct value) {
    surveys.insert(index, value);
    prefs.setStringList(
        'ff_surveys', _surveys.map((x) => x.serialize()).toList());
  }

  String _appVersion = "1.8.3";
  String get appVersion => _appVersion;
  set appVersion(String value) {
    _appVersion = value;
    prefs.setString('ff_appVersion', value);
    debugLogAppState(this);
  }

  CreditStruct _credit = CreditStruct();
  CreditStruct get credit => _credit?..logger = () => debugLogAppState(this);
  set credit(CreditStruct value) {
    _credit = value;
    prefs.setString('ff_credit', value.serialize());
    debugLogAppState(this);
  }

  void updateCreditStruct(Function(CreditStruct) updateFn) {
    updateFn(_credit);
    prefs.setString('ff_credit', _credit.serialize());
    debugLogAppState(this);
  }

  late LoggableList<CreditTransactionStruct> _creditTransactions =
      LoggableList([]);
  List<CreditTransactionStruct> get creditTransactions =>
      _creditTransactions?..logger = () => debugLogAppState(this);
  set creditTransactions(List<CreditTransactionStruct> value) {
    if (value != null) {
      _creditTransactions = LoggableList(value);
    }

    prefs.setStringList(
        'ff_creditTransactions', value.map((x) => x.serialize()).toList());
    debugLogAppState(this);
  }

  void addToCreditTransactions(CreditTransactionStruct value) {
    creditTransactions.add(value);
    prefs.setStringList('ff_creditTransactions',
        _creditTransactions.map((x) => x.serialize()).toList());
  }

  void removeFromCreditTransactions(CreditTransactionStruct value) {
    creditTransactions.remove(value);
    prefs.setStringList('ff_creditTransactions',
        _creditTransactions.map((x) => x.serialize()).toList());
  }

  void removeAtIndexFromCreditTransactions(int index) {
    creditTransactions.removeAt(index);
    prefs.setStringList('ff_creditTransactions',
        _creditTransactions.map((x) => x.serialize()).toList());
  }

  void updateCreditTransactionsAtIndex(
    int index,
    CreditTransactionStruct Function(CreditTransactionStruct) updateFn,
  ) {
    creditTransactions[index] = updateFn(_creditTransactions[index]);
    prefs.setStringList('ff_creditTransactions',
        _creditTransactions.map((x) => x.serialize()).toList());
  }

  void insertAtIndexInCreditTransactions(
      int index, CreditTransactionStruct value) {
    creditTransactions.insert(index, value);
    prefs.setStringList('ff_creditTransactions',
        _creditTransactions.map((x) => x.serialize()).toList());
  }

  Map<String, String> _chatDraftMessages = {};
  Map<String, String> get chatDraftMessages => _chatDraftMessages;

  void setChatDraft(String instanceId, String draftText) {
    if (draftText.trim().isEmpty) {
      _chatDraftMessages.remove(instanceId);
    } else {
      _chatDraftMessages[instanceId] = draftText;
    }
    prefs.setString('ff_chatDraftMessages', jsonEncode(_chatDraftMessages));
    debugLogAppState(this);
  }

  String getChatDraft(String instanceId) {
    return _chatDraftMessages[instanceId] ?? '';
  }

  void clearChatDraft(String instanceId) {
    _chatDraftMessages.remove(instanceId);
    prefs.setString('ff_chatDraftMessages', jsonEncode(_chatDraftMessages));
    debugLogAppState(this);
  }

  // Text selected in a session's transcript with "Add to chat", per session, as
  // stored maps (see custom_code/utils/chat_annotations.dart). Kept like the
  // draft so leaving the session and coming back keeps them.
  Map<String, dynamic> _chatAnnotations = {};

  void setChatAnnotations(String instanceId, List<Map<String, dynamic>> annotations) {
    if (annotations.isEmpty) {
      _chatAnnotations.remove(instanceId);
    } else {
      _chatAnnotations[instanceId] = annotations;
    }
    prefs.setString('ff_chatAnnotations', jsonEncode(_chatAnnotations));
  }

  dynamic getChatAnnotations(String instanceId) => _chatAnnotations[instanceId];

  void clearChatAnnotations(String instanceId) => setChatAnnotations(instanceId, const []);

  void clearAllChatAnnotations() {
    _chatAnnotations = {};
    prefs.remove('ff_chatAnnotations');
  }

  // The agent, model and effort picked for a session's next message, as stored
  // maps (see pages/agent_chat/chat_run_mixin.dart). They wait beside its draft.
  Map<String, dynamic> _chatPickedSettings = {};

  void setChatPickedSettings(String instanceId, Map<String, dynamic>? picked) {
    if (picked == null) {
      _chatPickedSettings.remove(instanceId);
    } else {
      _chatPickedSettings[instanceId] = picked;
    }
    prefs.setString('ff_chatPickedSettings', jsonEncode(_chatPickedSettings));
  }

  dynamic getChatPickedSettings(String instanceId) => _chatPickedSettings[instanceId];

  void clearAllChatPickedSettings() {
    _chatPickedSettings = {};
    prefs.remove('ff_chatPickedSettings');
  }

  Map<String, String> _lastSeenMessageIds = {};
  Map<String, String> get lastSeenMessageIds => _lastSeenMessageIds;

  void setLastSeenMessageId(String instanceId, String messageId) {
    _lastSeenMessageIds[instanceId] = messageId;
    prefs.setString('ff_lastSeenMessageIds', jsonEncode(_lastSeenMessageIds));
    debugLogAppState(this);
  }

  String getLastSeenMessageId(String instanceId) {
    return _lastSeenMessageIds[instanceId] ?? '';
  }

  // Backing storage lives in ChatMessagesCache (one file per instance,
  // debounced disk writes, isolate-encoded). These wrappers preserve the
  // legacy sync API so all existing call sites keep working unchanged.

  void setCachedMessages(String instanceId, List<dynamic> messages) {
    actions.ChatMessagesCache.instance.set(instanceId, messages);
  }

  /// Returns the cached message list synchronously. On a memory-cache miss
  /// returns an empty list immediately and kicks off a background disk read;
  /// FFAppState fires `notifyListeners` once that read completes so
  /// AnimatedBuilder/Consumer-wired widgets can pick up the data.
  List<dynamic> getCachedMessages(String instanceId) {
    return actions.ChatMessagesCache.instance.getSync(
      instanceId,
      onLoaded: notifyListeners,
    );
  }

  void clearCachedMessages(String instanceId) {
    actions.ChatMessagesCache.instance.delete(instanceId);
  }

  String _lastWebPreviewUrl = '';
  String get lastWebPreviewUrl => _lastWebPreviewUrl;

  void setLastWebPreviewUrl(String url) {
    _lastWebPreviewUrl = url.trim();
    prefs.setString('ff_lastWebPreviewUrl', _lastWebPreviewUrl);
    debugLogAppState(this);
  }

  void clearLastWebPreviewUrl() {
    _lastWebPreviewUrl = '';
    prefs.remove('ff_lastWebPreviewUrl');
    debugLogAppState(this);
  }

  bool _lastWebPreviewDesktopMode = false;
  bool get lastWebPreviewDesktopMode => _lastWebPreviewDesktopMode;

  void setLastWebPreviewDesktopMode(bool value) {
    _lastWebPreviewDesktopMode = value;
    prefs.setBool('ff_lastWebPreviewDesktopMode', value);
    debugLogAppState(this);
  }

  String _voiceTranscriptionLanguageTag = 'en';
  String get voiceTranscriptionLanguageTag => _voiceTranscriptionLanguageTag;

  void setVoiceTranscriptionLanguageTag(String value) {
    _voiceTranscriptionLanguageTag = value.trim().isEmpty ? 'en' : value.trim();
    prefs.setString(
      'ff_voiceTranscriptionLanguageTag',
      _voiceTranscriptionLanguageTag,
    );
    debugLogAppState(this);
  }

  /// App UI language preference: 'system' (follow device locale), 'en', or 'zh'.
  String _appLanguage = 'system';
  String get appLanguage => _appLanguage;

  void setAppLanguagePref(String value) {
    _appLanguage = value.trim().isEmpty ? 'system' : value.trim();
    prefs.setString('ff_appLanguage', _appLanguage);
    debugLogAppState(this);
  }

  late LoggableList<LocalDeletionStruct> _pendingDeletions = LoggableList([]);
  List<LocalDeletionStruct> get pendingDeletions =>
      _pendingDeletions?..logger = () => debugLogAppState(this);
  set pendingDeletions(List<LocalDeletionStruct> value) {
    if (value != null) {
      _pendingDeletions = LoggableList(value);
    }

    prefs.setStringList(
        'ff_pendingDeletions', value.map((x) => x.serialize()).toList());
    debugLogAppState(this);
  }

  void addToPendingDeletions(LocalDeletionStruct value) {
    pendingDeletions.add(value);
    prefs.setStringList('ff_pendingDeletions',
        _pendingDeletions.map((x) => x.serialize()).toList());
  }

  void removeFromPendingDeletions(LocalDeletionStruct value) {
    pendingDeletions.remove(value);
    prefs.setStringList('ff_pendingDeletions',
        _pendingDeletions.map((x) => x.serialize()).toList());
  }

  void removeAtIndexFromPendingDeletions(int index) {
    pendingDeletions.removeAt(index);
    prefs.setStringList('ff_pendingDeletions',
        _pendingDeletions.map((x) => x.serialize()).toList());
  }

  void updatePendingDeletionsAtIndex(
    int index,
    LocalDeletionStruct Function(LocalDeletionStruct) updateFn,
  ) {
    pendingDeletions[index] = updateFn(_pendingDeletions[index]);
    prefs.setStringList('ff_pendingDeletions',
        _pendingDeletions.map((x) => x.serialize()).toList());
  }

  void insertAtIndexInPendingDeletions(int index, LocalDeletionStruct value) {
    pendingDeletions.insert(index, value);
    prefs.setStringList('ff_pendingDeletions',
        _pendingDeletions.map((x) => x.serialize()).toList());
  }

  List<dynamic> _cachedMachines = [];
  List<dynamic> get cachedMachines => _cachedMachines;
  set cachedMachines(List<dynamic> value) {
    _cachedMachines = value;
    prefs.setString('ff_cachedMachines', jsonEncode(value));
    debugLogAppState(this);
  }

  late LoggableList<String> _cachedDirectories = LoggableList([]);
  List<String> get cachedDirectories =>
      _cachedDirectories?..logger = () => debugLogAppState(this);
  set cachedDirectories(List<String> value) {
    if (value != null) {
      _cachedDirectories = LoggableList(value);
    }
    prefs.setStringList('ff_cachedDirectories', value);
    debugLogAppState(this);
  }

  void addToCachedDirectories(String value) {
    if (value.trim().isEmpty) return;
    // Remove if already exists (to move to top)
    cachedDirectories.remove(value);
    // Add to beginning
    cachedDirectories.insert(0, value);
    // Keep only last 10 directories
    if (cachedDirectories.length > 10) {
      _cachedDirectories = LoggableList(cachedDirectories.sublist(0, 10));
    }
    prefs.setStringList('ff_cachedDirectories', _cachedDirectories);
  }

  UserPreferences _userPreferences = UserPreferences();
  UserPreferences get userPreferences => _userPreferences;
  void updateUserPreferences(UserPreferences Function(UserPreferences) updateFn) {
    _userPreferences = updateFn(_userPreferences);
    prefs.setString('ff_userPreferences', jsonEncode(_userPreferences.toJson()));
    debugLogAppState(this);
  }

  AnalyticsFlags _analyticsFlags = AnalyticsFlags();
  AnalyticsFlags get analyticsFlags => _analyticsFlags;
  void updateAnalyticsFlags(void Function(AnalyticsFlags) updateFn) {
    updateFn(_analyticsFlags);
    prefs.setString('ff_analyticsFlags', jsonEncode(_analyticsFlags.toJson()));
    debugLogAppState(this);
  }

  // Getting-started checklist UI state (the derived step completion is read
  // live from account data; only these dismiss/collapse bits are persisted).
  bool _gettingStartedDismissed = false;
  bool get gettingStartedDismissed => _gettingStartedDismissed;
  set gettingStartedDismissed(bool value) {
    _gettingStartedDismissed = value;
    prefs.setBool('ff_gettingStartedDismissed', value);
  }

  bool _gettingStartedCollapsed = false;
  bool get gettingStartedCollapsed => _gettingStartedCollapsed;
  set gettingStartedCollapsed(bool value) {
    _gettingStartedCollapsed = value;
    prefs.setBool('ff_gettingStartedCollapsed', value);
  }

  // Monotonic per-account cache of "the user has sent a real message" (the
  // truth comes from the server's message_sent, GET /onboarding). Seeds the
  // checklist's step 3 so a returning activated user with a session needs no
  // fetch. Reset on logout via
  // clearAllUserData so a new account on the same device starts unactivated.
  bool _gettingStartedActivated = false;
  bool get gettingStartedActivated => _gettingStartedActivated;
  set gettingStartedActivated(bool value) {
    _gettingStartedActivated = value;
    prefs.setBool('ff_gettingStartedActivated', value);
  }

  // "Starred us on GitHub" reward, the open-source twin of the App Store
  // review reward (`setting.rateForCredit`). Device-local like that one, and
  // reset on logout so a different account on this device can claim it too.
  bool _githubStarClaimed = false;
  bool get githubStarClaimed => _githubStarClaimed;
  set githubStarClaimed(bool value) {
    _githubStarClaimed = value;
    prefs.setBool('ff_githubStarClaimed', value);
  }

  // Home's "Vicoa is open source" card was dismissed with the X — the only
  // thing that hides it, since the card asks for nothing.
  bool _openSourceCardDismissed = false;
  bool get openSourceCardDismissed => _openSourceCardDismissed;
  set openSourceCardDismissed(bool value) {
    _openSourceCardDismissed = value;
    prefs.setBool('ff_openSourceCardDismissed', value);
  }

  // Cached agent instances (sessions)
  List<dynamic> _cachedAgentInstances = [];
  List<dynamic> get cachedAgentInstances => _cachedAgentInstances;
  set cachedAgentInstances(List<dynamic> value) {
    _cachedAgentInstances = value;
    prefs.setString('ff_cachedAgentInstances', jsonEncode(value));
    debugLogAppState(this);
  }

  DateTime? _cachedAgentInstancesTimestamp;
  DateTime? get cachedAgentInstancesTimestamp => _cachedAgentInstancesTimestamp;
  set cachedAgentInstancesTimestamp(DateTime? value) {
    _cachedAgentInstancesTimestamp = value;
    if (value != null) {
      prefs.setString('ff_cachedAgentInstancesTimestamp', value.toIso8601String());
    } else {
      prefs.remove('ff_cachedAgentInstancesTimestamp');
    }
    debugLogAppState(this);
  }

  // The user's projects (GET /projects, in the backend's order) so the home
  // page's "Project" grouping paints with real names in the synced order
  // before the refresh lands.
  List<dynamic> _cachedProjects = [];
  List<dynamic> get cachedProjects => _cachedProjects;
  set cachedProjects(List<dynamic> value) {
    _cachedProjects = value;
    prefs.setString('ff_cachedProjects', jsonEncode(value));
  }

  // Current git branch per session checkout ("machineId|cwd" -> branch) so
  // the home page's cards paint their branch from cache before the RPC lands.
  Map<String, String> _cachedCheckoutBranches = {};
  Map<String, String> get cachedCheckoutBranches => _cachedCheckoutBranches;
  set cachedCheckoutBranches(Map<String, String> value) {
    _cachedCheckoutBranches = value;
    prefs.setString('ff_cachedCheckoutBranches', jsonEncode(value));
  }

  // Pull requests behind the home page's git sessions, for the branch icon's
  // color (see `CheckoutPullRequests`). Opaque JSON owned by that class.
  Map<String, dynamic> _cachedCheckoutPullRequests = {};
  Map<String, dynamic> get cachedCheckoutPullRequests => _cachedCheckoutPullRequests;
  set cachedCheckoutPullRequests(Map<String, dynamic> value) {
    _cachedCheckoutPullRequests = value;
    prefs.setString('ff_cachedCheckoutPullRequests', jsonEncode(value));
  }

  // Cached agents
  List<dynamic> _cachedAgents = [];
  List<dynamic> get cachedAgents => _cachedAgents;
  set cachedAgents(List<dynamic> value) {
    _cachedAgents = value;
    prefs.setString('ff_cachedAgents', jsonEncode(value));
    debugLogAppState(this);
  }

  DateTime? _cachedAgentsTimestamp;
  DateTime? get cachedAgentsTimestamp => _cachedAgentsTimestamp;
  set cachedAgentsTimestamp(DateTime? value) {
    _cachedAgentsTimestamp = value;
    if (value != null) {
      prefs.setString('ff_cachedAgentsTimestamp', value.toIso8601String());
    } else {
      prefs.remove('ff_cachedAgentsTimestamp');
    }
    debugLogAppState(this);
  }

  DateTime? _cachedMachinesTimestamp;
  DateTime? get cachedMachinesTimestamp => _cachedMachinesTimestamp;
  set cachedMachinesTimestamp(DateTime? value) {
    _cachedMachinesTimestamp = value;
    if (value != null) {
      prefs.setString('ff_cachedMachinesTimestamp', value.toIso8601String());
    } else {
      prefs.remove('ff_cachedMachinesTimestamp');
    }
    debugLogAppState(this);
  }

  /// Clear all user data and cached sessions
  /// Use this when user logs out or deletes account
  void clearAllUserData() {
    // Clear user data
    user = UserStruct();
    credit = CreditStruct();
    creditTransactions = [];
    surveys = [];
    setting = SettingStruct();

    // Clear cached sessions
    cachedAgentInstances = [];
    cachedAgentInstancesTimestamp = null;
    cachedAgents = [];
    cachedAgentsTimestamp = null;
    cachedMachines = [];
    cachedMachinesTimestamp = null;
    cachedProjects = [];
    cachedCheckoutBranches = {};
    cachedCheckoutPullRequests = {};
    clearLastWebPreviewUrl();
    setLastWebPreviewDesktopMode(false);
    // Quotes from this account's sessions.
    clearAllChatAnnotations();
    clearAllChatPickedSettings();

    // Reset the getting-started checklist so a different account on this device
    // starts fresh (progress is per-account, not per-device).
    gettingStartedActivated = false;
    gettingStartedDismissed = false;
    gettingStartedCollapsed = false;

    // The GitHub-star reward is granted per account, so a new account on this
    // device starts able to claim it (same as `setting.rateForCredit`, which
    // resets with the SettingStruct above).
    githubStarClaimed = false;
    openSourceCardDismissed = false;
  }

  Map<String, DebugDataField> toDebugSerializableMap() => {
        'setting': debugSerializeParam(
          setting,
          ParamType.DataStruct,
          link:
              'https://app.flutterflow.io/project/vicoa-ivq0oy?tab=appValues&appValuesTab=state',
          searchReference:
              'reference=Ci0KEwoHc2V0dGluZxIIaHRlbXJydWdyFggUKhISEAoHU2V0dGluZxIFcGkzNXdaB3NldHRpbmc=',
          name: 'Setting',
          nullable: false,
        ),
        'user': debugSerializeParam(
          user,
          ParamType.DataStruct,
          link:
              'https://app.flutterflow.io/project/vicoa-ivq0oy?tab=appValues&appValuesTab=state',
          searchReference:
              'reference=CicKEAoEdXNlchIINGt5bjdkdXByEwgUKg8SDQoEVXNlchIFeXl1c2ZaBHVzZXI=',
          name: 'User',
          nullable: false,
        ),
        'surveys': debugSerializeParam(
          surveys,
          ParamType.DataStruct,
          isList: true,
          link:
              'https://app.flutterflow.io/project/vicoa-ivq0oy?tab=appValues&appValuesTab=state',
          searchReference:
              'reference=Ci4KEwoHc3VydmV5cxIIMDlkc2p6cGhyFxICCBQqERIPCgZTdXJ2ZXkSBW9sMHluWgdzdXJ2ZXlz',
          name: 'Survey',
          nullable: false,
        ),
        'appVersion': debugSerializeParam(
          appVersion,
          ParamType.String,
          link:
              'https://app.flutterflow.io/project/vicoa-ivq0oy?tab=appValues&appValuesTab=state',
          searchReference:
              'reference=ChwKFgoKYXBwVmVyc2lvbhIIN2dteW9zYmZyAggDWgphcHBWZXJzaW9u',
          name: 'String',
          nullable: false,
        ),
        'credit': debugSerializeParam(
          credit,
          ParamType.DataStruct,
          link:
              'https://app.flutterflow.io/project/vicoa-ivq0oy?tab=appValues&appValuesTab=state',
          searchReference:
              'reference=CisKEgoGY3JlZGl0Egh5Mno3MmY3d3IVCBQqERIPCgZDcmVkaXQSBWFrbHYyWgZjcmVkaXQ=',
          name: 'Credit',
          nullable: false,
        ),
        'creditTransactions': debugSerializeParam(
          creditTransactions,
          ParamType.DataStruct,
          isList: true,
          link:
              'https://app.flutterflow.io/project/vicoa-ivq0oy?tab=appValues&appValuesTab=state',
          searchReference:
              'reference=CkQKHgoSY3JlZGl0VHJhbnNhY3Rpb25zEghva3I0amtsZ3IiEgIIFCocEhoKEUNyZWRpdFRyYW5zYWN0aW9uEgU4OHIxZVoSY3JlZGl0VHJhbnNhY3Rpb25z',
          name: 'CreditTransaction',
          nullable: false,
        ),
        'pendingDeletions': debugSerializeParam(
          pendingDeletions,
          ParamType.DataStruct,
          isList: true,
          link:
              'https://app.flutterflow.io/project/vicoa-ivq0oy?tab=appValues&appValuesTab=state',
          searchReference:
              'reference=CkAKHAoQcGVuZGluZ0RlbGV0aW9ucxIINGE5ZGl2ajlyHhICCBQqGBIWCg1Mb2NhbERlbGV0aW9uEgVrZ252dHoAWhBwZW5kaW5nRGVsZXRpb25z',
          name: 'LocalDeletion',
          nullable: false,
        )
      };
}

class AnalyticsFlags {
  AnalyticsFlags({
    this.hasSentFirstMobileMessage = false,
    this.hasCreatedFirstRemoteSession = false,
  });

  bool hasSentFirstMobileMessage;
  bool hasCreatedFirstRemoteSession;

  factory AnalyticsFlags.fromJson(Map<String, dynamic> json) => AnalyticsFlags(
        hasSentFirstMobileMessage: json['hasSentFirstMobileMessage'] as bool? ?? false,
        hasCreatedFirstRemoteSession: json['hasCreatedFirstRemoteSession'] as bool? ?? false,
      );

  Map<String, dynamic> toJson() => {
        'hasSentFirstMobileMessage': hasSentFirstMobileMessage,
        'hasCreatedFirstRemoteSession': hasCreatedFirstRemoteSession,
      };
}

class UserPreferences {
  UserPreferences({
    this.newSessionMachineId,
    this.newSessionAgentType,
    this.newSessionDirectory,
    this.newSessionWorktree,
    this.homeFilterGroupBy = 'Time',
    this.homeFilterStatus = 'All',
    this.homeCollapsedGroups = const [],
    this.homeDisplayMachines = false,
    this.homeFilterAgentType = 'All',
    this.homeFilterDateRange = 'All Time',
    this.homeFilterCustomStart,
    this.homeFilterCustomEnd,
    this.tasksCollapsedStatuses = const [],
    this.tasksProjectFilter,
    this.tasksRelationFilter = const [],
    this.tasksLabelFilter = const [],
    this.tasksShowStatus = false,
    this.tasksShowPriority = true,
    this.tasksShowProject = true,
    this.tasksShowLabels = true,
    this.usageOnHome = true,
    this.usageHomeWindow,
    this.usageShowLeft = false,
    this.automationsSort,
  });

  String? newSessionMachineId;
  String? newSessionAgentType;
  // Working directory last used with [newSessionMachineId]; restored only when
  // that machine is re-selected, else the machine's own default stands.
  String? newSessionDirectory;
  // Worktree last used with [newSessionMachineId] + [newSessionDirectory], as
  // {mode, path, branch}; restored only when both still match ('none' clears it
  // rather than being stored). Loosely typed to keep this struct dependency-free.
  Map<String, dynamic>? newSessionWorktree;
  String homeFilterGroupBy;
  String homeFilterStatus;
  // Home groups the user folded, as `collapsedGroupMemoryKey` names them
  // (`project:<id>`, `status:<label>`, `pinned`, and in the Machines view
  // `machine:<id>` and `machine:<id>/<group key>`); every other group is open.
  List<String> homeCollapsedGroups;
  // Home heads each machine's sessions with its name (Display > Machines).
  bool homeDisplayMachines;
  String homeFilterAgentType;
  String homeFilterDateRange;
  // The picked days of a 'Custom' [homeFilterDateRange], as ISO 8601 strings.
  String? homeFilterCustomStart;
  String? homeFilterCustomEnd;
  // Tasks list: the status sections folded, the project filtered on (a project
  // id, `kNoProjectFilter`, or null for all), the Relation to me values ticked
  // (`kTaskRelations`; empty for no filter), the label ids picked (empty for no
  // filter) and the card properties shown.
  List<String> tasksCollapsedStatuses;
  String? tasksProjectFilter;
  List<String> tasksRelationFilter;
  List<String> tasksLabelFilter;
  bool tasksShowStatus;
  bool tasksShowPriority;
  bool tasksShowProject;
  bool tasksShowLabels;
  // Agent usage. `usageHomeWindow` is a `usageWindowKey`, null until first known.
  bool usageOnHome;
  String? usageHomeWindow;
  bool usageShowLeft;
  // In the shape of `AutomationSort.toJson`.
  Map<String, dynamic>? automationsSort;

  factory UserPreferences.fromJson(Map<String, dynamic> json) => UserPreferences(
        newSessionMachineId: json['newSessionMachineId'] as String?,
        newSessionAgentType: json['newSessionAgentType'] as String?,
        newSessionDirectory: json['newSessionDirectory'] as String?,
        newSessionWorktree: (json['newSessionWorktree'] as Map?)?.cast<String, dynamic>(),
        homeFilterGroupBy: json['homeFilterGroupBy'] as String? ?? 'Time',
        homeFilterStatus: json['homeFilterStatus'] as String? ?? 'All',
        homeCollapsedGroups: (json['homeCollapsedGroups'] as List?)?.whereType<String>().toList() ?? const [],
        homeDisplayMachines: json['homeDisplayMachines'] as bool? ?? false,
        homeFilterAgentType: json['homeFilterAgentType'] as String? ?? 'All',
        homeFilterDateRange: json['homeFilterDateRange'] as String? ?? 'All Time',
        homeFilterCustomStart: json['homeFilterCustomStart'] as String?,
        homeFilterCustomEnd: json['homeFilterCustomEnd'] as String?,
        tasksCollapsedStatuses: (json['tasksCollapsedStatuses'] as List?)?.whereType<String>().toList() ?? const [],
        tasksProjectFilter: json['tasksProjectFilter'] as String?,
        tasksRelationFilter: (json['tasksRelationFilter'] as List?)?.whereType<String>().toList() ?? const [],
        tasksLabelFilter: (json['tasksLabelFilter'] as List?)?.whereType<String>().toList() ?? const [],
        tasksShowStatus: json['tasksShowStatus'] as bool? ?? false,
        tasksShowPriority: json['tasksShowPriority'] as bool? ?? true,
        tasksShowProject: json['tasksShowProject'] as bool? ?? true,
        tasksShowLabels: json['tasksShowLabels'] as bool? ?? true,
        usageOnHome: json['usageOnHome'] as bool? ?? true,
        usageHomeWindow: json['usageHomeWindow'] as String?,
        usageShowLeft: json['usageShowLeft'] as bool? ?? false,
        automationsSort: switch (json['automationsSort']) { final Map<String, dynamic> saved => saved, _ => null },
      );

  Map<String, dynamic> toJson() => {
        if (newSessionMachineId != null) 'newSessionMachineId': newSessionMachineId,
        if (newSessionAgentType != null) 'newSessionAgentType': newSessionAgentType,
        if (newSessionDirectory != null) 'newSessionDirectory': newSessionDirectory,
        if (newSessionWorktree != null) 'newSessionWorktree': newSessionWorktree,
        'homeFilterGroupBy': homeFilterGroupBy,
        'homeFilterStatus': homeFilterStatus,
        if (homeCollapsedGroups.isNotEmpty) 'homeCollapsedGroups': homeCollapsedGroups,
        if (homeDisplayMachines) 'homeDisplayMachines': homeDisplayMachines,
        'homeFilterAgentType': homeFilterAgentType,
        'homeFilterDateRange': homeFilterDateRange,
        if (homeFilterCustomStart != null) 'homeFilterCustomStart': homeFilterCustomStart,
        if (homeFilterCustomEnd != null) 'homeFilterCustomEnd': homeFilterCustomEnd,
        if (tasksCollapsedStatuses.isNotEmpty) 'tasksCollapsedStatuses': tasksCollapsedStatuses,
        if (tasksProjectFilter != null) 'tasksProjectFilter': tasksProjectFilter,
        if (tasksRelationFilter.isNotEmpty) 'tasksRelationFilter': tasksRelationFilter,
        if (tasksLabelFilter.isNotEmpty) 'tasksLabelFilter': tasksLabelFilter,
        'tasksShowStatus': tasksShowStatus,
        'tasksShowPriority': tasksShowPriority,
        'tasksShowProject': tasksShowProject,
        'tasksShowLabels': tasksShowLabels,
        'usageOnHome': usageOnHome,
        if (usageHomeWindow != null) 'usageHomeWindow': usageHomeWindow,
        'usageShowLeft': usageShowLeft,
        if (automationsSort != null) 'automationsSort': automationsSort,
      };
}

void _safeInit(Function() initializeField) {
  try {
    initializeField();
  } catch (_) {}
}

Future _safeInitAsync(Function() initializeField) async {
  try {
    await initializeField();
  } catch (_) {}
}
