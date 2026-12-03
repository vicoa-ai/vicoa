import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/custom_code/actions/index.dart' as actions;
import '/custom_code/actions/rpc_files.dart';
import '/custom_code/utils/machine_utils.dart';
import '/custom_code/utils/project_paths.dart';
import '/flutter_flow/flutter_flow_icon_button.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/flutter_flow/flutter_flow_widgets.dart';
import '/l10n/app_localizations.dart';
import '/pages/snack_bar/snack_bar_widget.dart';
import '/pages/tasks/task_glyphs.dart' show TaskProjectIcon;
import 'machine_folder_browser.dart';

/// What the "Set project location" sheet settled on: the machine to work on
/// and the project's folder there.
class ProjectLocationResult {
  const ProjectLocationResult({required this.machineId, required this.path, this.project});

  /// The machine just set up, or, for "Use <machine> instead", the one that
  /// already has the project.
  final String machineId;

  /// The project's folder on [machineId], as stored.
  final String path;

  /// The project as the server returned it once the folder was linked; null
  /// for "Use <machine> instead", which saves nothing.
  final Map<String, dynamic>? project;
}

/// Links a project to a folder on one machine (`PUT /projects/{id}/directories`).
typedef SaveProjectLocation = Future<Map<String, dynamic>> Function(String projectId, String machineId, String localPath);

/// "Set project location": link [project] to its folder on [machine].
///
/// A project spans machines, but where its code lives is per machine, so a
/// machine that just connected has none of the user's projects set up. The
/// new-session folder picker lists those under "Project folder not set up on <machine>" and
/// opens this sheet for one; so does a project the composer is asked to start
/// in, or switch to a machine with, where it isn't set up yet. It starts from
/// where the project lives on the user's other machines
/// ([suggestedProjectLocation]), checks that the folder exists on this one
/// while the user types, and browses the machine's home over RPC — a phone has
/// no folder picker for another computer. Saving links the folder, which also
/// files the sessions that already ran there under the project.
///
/// [offerOtherMachine] adds "Use <machine> instead" for an online machine that
/// already has the project. [call] and [save] default to the live WebSocket
/// RPC and the API. Returns null when dismissed.
Future<ProjectLocationResult?> showSetProjectLocationSheet({
  required BuildContext context,
  required Map<String, dynamic> project,
  required dynamic machine,
  required List<dynamic> machines,
  required bool Function(dynamic machine) isOnline,
  bool offerOtherMachine = true,
  RpcCaller? call,
  SaveProjectLocation? save,
}) {
  return showModalBottomSheet<ProjectLocationResult>(
    context: context,
    isScrollControlled: true,
    useSafeArea: false,
    backgroundColor: Colors.transparent,
    builder: (ctx) => _SetProjectLocationSheet(
      project: project,
      machine: machine,
      machines: machines,
      isOnline: isOnline,
      offerOtherMachine: offerOtherMachine,
      call: call ?? actions.VicoaWsClient.instance.callRpc,
      save: save ?? actions.apiSetProjectDirectory,
    ),
  );
}

/// Where the project is already set up, for the hint and "Use <machine> instead".
typedef _Elsewhere = ({String machineId, String name, String path, bool online});

class _SetProjectLocationSheet extends StatefulWidget {
  const _SetProjectLocationSheet({
    required this.project,
    required this.machine,
    required this.machines,
    required this.isOnline,
    required this.offerOtherMachine,
    required this.call,
    required this.save,
  });

  final Map<String, dynamic> project;
  final dynamic machine;
  final List<dynamic> machines;
  final bool Function(dynamic machine) isOnline;
  final bool offerOtherMachine;
  final RpcCaller call;
  final SaveProjectLocation save;

  @override
  State<_SetProjectLocationSheet> createState() => _SetProjectLocationSheetState();
}

class _SetProjectLocationSheetState extends State<_SetProjectLocationSheet> {
  late final String _machineId = machineId(widget.machine) ?? '';
  late final String _machineName = machineDisplayName(widget.machine);
  late final String? _homeDir = getMachineHomeDir(widget.machine);
  late final bool _online = widget.isOnline(widget.machine);

  /// The starting value: the folder already linked here, else the guess from
  /// the user's other machines.
  late final String _suggested = projectFolderOn(widget.project, _machineId) ??
      suggestedProjectLocation(widget.project, _machineId, widget.machines) ??
      '';
  late final TextEditingController _controller = TextEditingController(text: _suggested);

  /// What the machine said about the folder in the field; null until it has
  /// answered, and while the field is empty or the machine offline.
  FolderCheck? _check;
  bool _checking = false;
  Timer? _checkTimer;
  int _checkToken = 0;
  bool _browsing = false;
  bool _saving = false;

  String get _path => _controller.text.trim();

  @override
  void initState() {
    super.initState();
    _controller.addListener(_onPathChanged);
    _scheduleCheck();
  }

  @override
  void dispose() {
    _checkTimer?.cancel();
    _controller.removeListener(_onPathChanged);
    _controller.dispose();
    super.dispose();
  }

  String? _lastPath;

  void _onPathChanged() {
    // The listener also fires on selection moves; only a new path re-checks.
    if (_path == _lastPath) return;
    setState(_scheduleCheck);
  }

  /// Ask the machine about the folder once typing settles.
  void _scheduleCheck() {
    _lastPath = _path;
    _checkTimer?.cancel();
    final token = ++_checkToken;
    final path = _path;
    if (!_online || path.isEmpty) {
      _check = null;
      _checking = false;
      return;
    }
    _checking = true;
    _checkTimer = Timer(const Duration(milliseconds: 350), () async {
      final result = await rpcCheckFolder(call: widget.call, machineId: _machineId, path: path);
      if (!mounted || token != _checkToken) return;
      setState(() {
        _check = result;
        _checking = false;
      });
    });
  }

  bool get _blocked => _check == FolderCheck.missing || _check == FolderCheck.notAFolder;
  bool get _canSave => _path.isNotEmpty && !_saving && !_checking && !_blocked;

  List<_Elsewhere> _elsewhere(AppLocalizations l10n) {
    final raw = widget.project['directories'];
    if (raw is! List) return const [];
    final rows = <_Elsewhere>[];
    for (final d in raw.whereType<Map>()) {
      final id = d['machine_id']?.toString() ?? '';
      final path = d['local_path']?.toString() ?? '';
      if (id.isEmpty || id == _machineId || path.isEmpty) continue;
      final other = widget.machines.cast<dynamic>().firstWhere((m) => machineId(m) == id, orElse: () => null);
      final stored = d['machine_name']?.toString().trim() ?? '';
      rows.add((
        machineId: id,
        name: stored.isNotEmpty ? stored : (other != null ? machineDisplayName(other) : l10n.projectLocationAnotherMachine),
        path: path,
        online: other != null && widget.isOnline(other),
      ));
    }
    return rows;
  }

  static _Elsewhere? _firstOnline(List<_Elsewhere> rows) {
    for (final d in rows) {
      if (d.online) return d;
    }
    return null;
  }

  Future<void> _save() async {
    if (!_canSave) return;
    HapticFeedback.lightImpact();
    FocusScope.of(context).unfocus();
    final l10n = AppLocalizations.of(context);
    setState(() => _saving = true);
    final localPath = tildePath(_path, _homeDir);
    try {
      final projectId = widget.project['id']?.toString() ?? '';
      final updated = await widget.save(projectId, _machineId, localPath);
      if (!mounted) return;
      Navigator.of(context).pop(ProjectLocationResult(machineId: _machineId, path: localPath, project: updated));
    } catch (e) {
      if (!mounted) return;
      setState(() => _saving = false);
      final reason = actions.apiRefusalReason(e);
      _snack(reason == null ? l10n.projectLocationSaveFailed : '${l10n.projectLocationSaveFailed}: $reason');
    }
  }

  /// A toast over the sheet; not awaited, so nothing waits on its dismissal.
  void _snack(String message) {
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      barrierColor: Colors.transparent,
      builder: (ctx) => Padding(padding: MediaQuery.viewInsetsOf(ctx), child: SnackBarWidget(content: message)),
    );
  }

  /// Where the browser opens: the parent of the folder in the field, so its
  /// siblings are in view too; the home for a folder outside it.
  String get _browseStart {
    final below = homeRelative(tildePath(_path, _homeDir));
    if (below == null || below.isEmpty) return '';
    final parts = below.split('/')..removeLast();
    return parts.join('/');
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final media = MediaQuery.of(context);
    final projectName = widget.project['name']?.toString() ?? '';
    final elsewhere = _elsewhere(l10n);
    final switchTo = widget.offerOtherMachine ? _firstOnline(elsewhere) : null;
    final noteStyle = theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, color: theme.secondaryText);
    // Clear of the status bar whatever the keyboard leaves.
    final maxHeight = math.min(media.size.height * 0.85, media.size.height - media.viewInsets.bottom - media.padding.top - 8.0);

    return Padding(
      padding: EdgeInsets.only(bottom: media.viewInsets.bottom),
      child: Container(
        width: double.infinity,
        constraints: BoxConstraints(maxHeight: maxHeight),
        decoration: BoxDecoration(
          color: theme.secondaryBackground,
          borderRadius: const BorderRadius.only(topLeft: Radius.circular(24.0), topRight: Radius.circular(24.0)),
        ),
        // Tap anywhere outside the text field to dismiss the keyboard.
        child: GestureDetector(
          onTap: () => FocusScope.of(context).unfocus(),
          behavior: HitTestBehavior.translucent,
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(0.0, 12.0, 0.0, 0.0),
              child: Container(
                width: 50.0,
                height: 4.0,
                decoration: BoxDecoration(color: theme.alternate, borderRadius: BorderRadius.circular(8.0)),
              ),
            ),
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(16.0, 16.0, 16.0, 0.0),
              child: Row(children: [
                FlutterFlowIconButton(
                  borderColor: theme.alternate,
                  borderRadius: 10.0,
                  borderWidth: 1.0,
                  buttonSize: 40.0,
                  icon: Icon(Icons.close_rounded, color: theme.secondaryText, size: 20.0),
                  onPressed: () {
                    HapticFeedback.lightImpact();
                    Navigator.pop(context);
                  },
                ),
                Expanded(
                  child: Text(
                    l10n.projectLocationTitle,
                    textAlign: TextAlign.center,
                    style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w600), fontSize: 19.0, fontWeight: FontWeight.w600),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                // Balances the close button so the title sits centred.
                const SizedBox(width: 40.0),
              ]),
            ),
            Flexible(
              child: SingleChildScrollView(
                padding: const EdgeInsetsDirectional.fromSTEB(16.0, 16.0, 16.0, 8.0),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(
                    l10n.projectLocationDescription(projectName, _machineName),
                    style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 15.0, color: theme.secondaryText),
                  ),
                  const SizedBox(height: 12.0),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 10.0),
                    decoration: BoxDecoration(color: theme.primaryBackground, borderRadius: BorderRadius.circular(12.0)),
                    child: Row(children: [
                      TaskProjectIcon(project: widget.project, size: 18.0),
                      const SizedBox(width: 10.0),
                      Expanded(
                        child: Text(
                          projectName,
                          style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w500), fontSize: 15.0, fontWeight: FontWeight.w500),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ]),
                  ),
                  const SizedBox(height: 12.0),
                  Row(children: [
                    Expanded(
                      child: Container(
                        decoration: BoxDecoration(color: theme.primaryBackground, borderRadius: BorderRadius.circular(12.0)),
                        padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 2.0),
                        child: TextField(
                          controller: _controller,
                          autocorrect: false,
                          enableSuggestions: false,
                          textInputAction: TextInputAction.done,
                          onSubmitted: (_) => _save(),
                          decoration: InputDecoration(
                            hintText: '~/projects/my-app',
                            hintStyle: theme.bodyMedium.override(color: theme.secondaryText.withValues(alpha: 0.5), fontSize: 14.0),
                            border: InputBorder.none,
                          ),
                          style: theme.bodyMedium.override(font: GoogleFonts.firaCode(), fontSize: 14.0),
                        ),
                      ),
                    ),
                    if (_online) ...[
                      const SizedBox(width: 8.0),
                      _BrowseButton(
                        label: l10n.projectLocationBrowse,
                        active: _browsing,
                        onTap: () {
                          HapticFeedback.lightImpact();
                          FocusScope.of(context).unfocus();
                          setState(() => _browsing = !_browsing);
                        },
                      ),
                    ],
                  ]),
                  const SizedBox(height: 6.0),
                  _FolderCheckLine(
                    check: _check,
                    checking: _checking,
                    online: _online,
                    machineName: _machineName,
                    hasPath: _path.isNotEmpty,
                    // Still the guess from another machine: not finding it there
                    // is expected, not a mistake to flag.
                    isSuggestion: _suggested.isNotEmpty && _path == _suggested.trim(),
                  ),
                  if (_browsing && _online) ...[
                    const SizedBox(height: 10.0),
                    MachineFolderBrowser(
                      machineId: _machineId,
                      start: _browseStart,
                      call: widget.call,
                      onChange: (path) {
                        _controller.value = TextEditingValue(text: path, selection: TextSelection.collapsed(offset: path.length));
                      },
                    ),
                  ],
                  if (elsewhere.isNotEmpty) ...[
                    const SizedBox(height: 12.0),
                    Text(
                      elsewhere.take(2).map((d) => l10n.projectLocationElsewhere(d.name, d.path)).join(' '),
                      style: noteStyle.copyWith(color: theme.secondaryText.withValues(alpha: 0.7)),
                    ),
                  ],
                ]),
              ),
            ),
            Padding(
              padding: const EdgeInsetsDirectional.fromSTEB(16.0, 8.0, 16.0, 0.0),
              child: FFButtonWidget(
                onPressed: _canSave ? _save : null,
                text: l10n.projectLocationSetLocation,
                // The disabled state while saving says enough; FFButtonWidget's
                // own spinner would replace the label.
                showLoadingIndicator: false,
                options: FFButtonOptions(
                  width: double.infinity,
                  height: 52.0,
                  padding: const EdgeInsetsDirectional.fromSTEB(24.0, 0.0, 24.0, 0.0),
                  iconPadding: EdgeInsetsDirectional.zero,
                  color: theme.primary,
                  textStyle: theme.titleSmall.override(
                    font: GoogleFonts.sourceSans3(fontWeight: FontWeight.normal),
                    color: Colors.white,
                    fontSize: 17.0,
                    letterSpacing: 0.0,
                    fontWeight: FontWeight.normal,
                  ),
                  elevation: 0.0,
                  borderSide: const BorderSide(color: Colors.transparent, width: 1.0),
                  borderRadius: BorderRadius.circular(14.0),
                  disabledColor: theme.disabledButton,
                ),
              ),
            ),
            if (switchTo != null)
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(16.0, 4.0, 16.0, 0.0),
                child: TextButton(
                  onPressed: () {
                    HapticFeedback.lightImpact();
                    Navigator.of(context).pop(ProjectLocationResult(machineId: switchTo.machineId, path: switchTo.path));
                  },
                  child: Text(l10n.projectLocationUseInstead(switchTo.name), style: noteStyle.copyWith(fontSize: 14.0)),
                ),
              ),
            // Clear of the home indicator; `padding.bottom` is already 0 once
            // the keyboard covers it, so this never double-counts.
            SizedBox(height: 16.0 + media.padding.bottom),
          ]),
        ),
      ),
    );
  }
}

class _BrowseButton extends StatelessWidget {
  const _BrowseButton({required this.label, required this.active, required this.onTap});
  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Material(
      color: active ? theme.primaryText.withValues(alpha: 0.10) : theme.primaryBackground,
      borderRadius: BorderRadius.circular(12.0),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12.0),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 14.0),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(Icons.folder_open_outlined, color: active ? theme.primaryText : theme.secondaryText, size: 18.0),
            const SizedBox(width: 6.0),
            Text(label, style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 14.0, color: theme.primaryText)),
          ]),
        ),
      ),
    );
  }
}

/// The line under the field: what the machine says about the folder.
class _FolderCheckLine extends StatelessWidget {
  const _FolderCheckLine({
    required this.check,
    required this.checking,
    required this.online,
    required this.machineName,
    required this.hasPath,
    required this.isSuggestion,
  });
  final FolderCheck? check;
  final bool checking;
  final bool online;
  final String machineName;
  final bool hasPath;
  final bool isSuggestion;

  @override
  Widget build(BuildContext context) {
    if (!hasPath) return const SizedBox.shrink();
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final muted = theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, color: theme.secondaryText);
    final error = muted.copyWith(color: theme.error);
    if (!online) return Text(l10n.projectLocationOffline(machineName), style: muted);
    if (checking) return Text(l10n.projectLocationChecking(machineName), style: muted);
    switch (check) {
      case FolderCheck.found:
        return Row(children: [
          Icon(Icons.check_rounded, color: theme.secondaryText, size: 14.0),
          const SizedBox(width: 4.0),
          Expanded(child: Text(l10n.projectLocationFound(machineName), style: muted)),
        ]);
      case FolderCheck.missing:
        return isSuggestion
            ? Text(l10n.projectLocationNotAtSamePath(machineName), style: muted)
            : Text(l10n.projectLocationMissing(machineName), style: error);
      case FolderCheck.notAFolder:
        return Text(l10n.projectLocationNotAFolder, style: error);
      case FolderCheck.unknown:
      case null:
        return const SizedBox.shrink();
    }
  }
}
