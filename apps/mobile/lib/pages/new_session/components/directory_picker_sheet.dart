import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/start_ellipsis_text.dart';
import '/custom_code/utils/project_paths.dart';
import '/flutter_flow/flutter_flow_icon_button.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';
import '/pages/tasks/task_glyphs.dart' show TaskProjectIcon;

/// Bottom-sheet for picking the project folder. Styled to match the
/// message_selection_sheet pattern: full-bleed container with a handle bar,
/// Close / Title / Done header, and the body beneath. It is as tall as its
/// content, capped at 65% of the screen — a couple of projects make a short
/// sheet, a long list scrolls inside the cap (the web popover's `max-h`). With
/// the keyboard up it collapses to the header + path input and sits on top of
/// the keyboard.
///
/// Two callers, two lists. The new-session screen passes [projects] — the
/// projects linked to a folder on the selected machine, newest activity first
/// — and the sheet shows them on top, then the user's other projects
/// ([unlinkedProjects]) under "Project folder not set up on [machineName]", then the path
/// input for any other folder (a project's subfolder, or a brand-new one the
/// backend mints a project for on the first spawn). Picking a project that
/// isn't set up closes the sheet and hands it to [onSetLocation], which asks
/// where it lives on that machine. The automation editor passes plain
/// [recentDirectories] instead. The screen renders only a click-target
/// container that opens this sheet.
///
/// Returns the chosen directory (or `null` on cancel, and for a project handed
/// to [onSetLocation]).
Future<String?> showDirectoryPickerSheet({
  required BuildContext context,
  required String initial,
  List<ProjectPickerEntry> projects = const [],
  String? selectedProjectId,
  List<Map<String, dynamic>> unlinkedProjects = const [],
  String? machineName,
  void Function(Map<String, dynamic> project)? onSetLocation,
  List<String> recentDirectories = const [],
}) async {
  return showModalBottomSheet<String>(
    context: context,
    isScrollControlled: true,
    useSafeArea: false,
    backgroundColor: Colors.transparent,
    builder: (ctx) => _DirectoryPickerSheet(
      initial: initial,
      projects: projects,
      selectedProjectId: selectedProjectId,
      // The group only makes sense with somewhere to send the pick.
      unlinked: onSetLocation == null ? const [] : unlinkedProjects,
      machineName: machineName,
      onSetLocation: onSetLocation,
      recent: recentDirectories,
    ),
  );
}

class _DirectoryPickerSheet extends StatefulWidget {
  const _DirectoryPickerSheet({
    required this.initial,
    required this.projects,
    required this.selectedProjectId,
    required this.unlinked,
    required this.machineName,
    required this.onSetLocation,
    required this.recent,
  });
  final String initial;
  final List<ProjectPickerEntry> projects;
  final String? selectedProjectId;
  final List<Map<String, dynamic>> unlinked;
  final String? machineName;
  final void Function(Map<String, dynamic> project)? onSetLocation;
  final List<String> recent;

  @override
  State<_DirectoryPickerSheet> createState() => _DirectoryPickerSheetState();
}

class _DirectoryPickerSheetState extends State<_DirectoryPickerSheet> {
  late final TextEditingController _controller;
  late final FocusNode _focusNode;

  @override
  void initState() {
    super.initState();
    _controller = TextEditingController(text: widget.initial)
      ..selection = TextSelection.collapsed(offset: widget.initial.length);
    _focusNode = FocusNode();
    _controller.addListener(_onTextChanged);
    // Open with the keyboard down so the recent-directories list is reachable;
    // the field only focuses when the user taps it.
  }

  void _onTextChanged() => setState(() {});

  @override
  void dispose() {
    _controller.removeListener(_onTextChanged);
    _controller.dispose();
    _focusNode.dispose();
    super.dispose();
  }

  bool get _canConfirm => _controller.text.trim().isNotEmpty;

  void _confirm() {
    if (!_canConfirm) return;
    HapticFeedback.lightImpact();
    Navigator.of(context).pop(_controller.text.trim());
  }

  void _pickRecent(String dir) {
    HapticFeedback.lightImpact();
    Navigator.of(context).pop(dir);
  }

  /// A project with no folder on this machine: close, then ask where it lives.
  void _setLocation(Map<String, dynamic> project) {
    HapticFeedback.lightImpact();
    Navigator.of(context).pop();
    widget.onSetLocation?.call(project);
  }

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final media = MediaQuery.of(context);
    // While a path is being typed the lists are dead weight: they collapse and
    // the sheet shrinks to header + input, riding on top of the keyboard,
    // instead of squeezing a fixed-height column into whatever is left above
    // it (which is where a sub-pixel overflow came from on tall keyboards).
    final keyboardUp = media.viewInsets.bottom > 0;
    final showProjects = widget.projects.isNotEmpty && !keyboardUp;
    final showUnlinked = widget.unlinked.isNotEmpty && !keyboardUp;
    final showRecent = widget.recent.isNotEmpty && !keyboardUp;
    return Padding(
      padding: EdgeInsets.only(bottom: media.viewInsets.bottom),
      // Slide the header down as the keyboard rises (and back up once it is
      // gone) rather than snapping between the two heights.
      child: AnimatedSize(
        duration: const Duration(milliseconds: 200),
        curve: Curves.easeOut,
        alignment: Alignment.bottomCenter,
        child: Container(
          width: double.infinity,
          // Content-sized up to the cap: the lists below are loose Flexibles
          // over shrink-wrapped ListViews, so they take only their rows and
          // scroll once the cap bites, and nothing pads the sheet out.
          constraints: BoxConstraints(maxHeight: media.size.height * 0.65),
          decoration: BoxDecoration(
            color: theme.secondaryBackground,
            borderRadius: const BorderRadius.only(topLeft: Radius.circular(24.0), topRight: Radius.circular(24.0)),
          ),
          // Tap anywhere outside the text field to dismiss the keyboard.
          child: GestureDetector(
            onTap: () => FocusScope.of(context).unfocus(),
            behavior: HitTestBehavior.translucent,
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              _SheetHandle(),
              _SheetHeader(
                title: l10n.directoryPickerProject,
                canConfirm: _canConfirm,
                onClose: () { HapticFeedback.lightImpact(); Navigator.pop(context); },
                onConfirm: _confirm,
              ),
              // Projects first (the common case is picking one), then the ones
              // not set up on this machine, in one scroll so a long list of
              // either doesn't starve the other; the path input for everything
              // else beneath. When the caller passes plain recent folders
              // instead (the automation editor), those take the list slot.
              if (showProjects || showUnlinked)
                Flexible(
                  child: ListView(
                    padding: const EdgeInsetsDirectional.fromSTEB(16.0, 0.0, 16.0, 0.0),
                    shrinkWrap: true,
                    children: [
                      if (showProjects) ...[
                        Padding(
                          padding: const EdgeInsetsDirectional.fromSTEB(0.0, 16.0, 0.0, 8.0),
                          child: Align(alignment: AlignmentDirectional.centerStart, child: _sectionLabel(context, l10n.directoryPickerProjects)),
                        ),
                        for (var i = 0; i < widget.projects.length; i++) ...[
                          if (i > 0) const SizedBox(height: 8.0),
                          _ProjectRow(
                            entry: widget.projects[i],
                            selected: widget.projects[i].id == widget.selectedProjectId,
                            onTap: _pickRecent,
                          ),
                        ],
                      ],
                      if (showUnlinked) ...[
                        Padding(
                          padding: EdgeInsetsDirectional.fromSTEB(0.0, showProjects ? 20.0 : 16.0, 0.0, 8.0),
                          child: Align(
                            alignment: AlignmentDirectional.centerStart,
                            child: _sectionLabel(context, l10n.directoryPickerNotSetUpOn(widget.machineName ?? l10n.directoryPickerThisMachine)),
                          ),
                        ),
                        for (var i = 0; i < widget.unlinked.length; i++) ...[
                          if (i > 0) const SizedBox(height: 8.0),
                          _UnlinkedProjectRow(project: widget.unlinked[i], onTap: _setLocation),
                        ],
                      ],
                    ],
                  ),
                ),
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(16.0, 16.0, 16.0, 8.0),
                child: Align(alignment: AlignmentDirectional.centerStart, child: _sectionLabel(context, l10n.directoryPickerFolder)),
              ),
              Padding(
                padding: const EdgeInsetsDirectional.fromSTEB(16.0, 0.0, 16.0, 0.0),
                child: _DirectoryTextField(controller: _controller, focusNode: _focusNode, onSubmit: (_) => _confirm()),
              ),
              if (showRecent) ...[
                Padding(
                  padding: const EdgeInsetsDirectional.fromSTEB(16.0, 20.0, 16.0, 8.0),
                  child: Align(alignment: AlignmentDirectional.centerStart, child: _sectionLabel(context, l10n.directoryPickerRecent)),
                ),
                Flexible(
                  child: Padding(
                    padding: const EdgeInsetsDirectional.fromSTEB(16.0, 0.0, 16.0, 0.0),
                    child: _RecentDirectoryList(directories: widget.recent, onTap: _pickRecent),
                  ),
                ),
              ],
              // Clear of the home indicator; `padding.bottom` is already 0 once
              // the keyboard covers it, so this never double-counts.
              SizedBox(height: 16.0 + media.padding.bottom),
            ]),
          ),
        ),
      ),
    );
  }
}

Widget _sectionLabel(BuildContext context, String label) {
  final theme = FlutterFlowTheme.of(context);
  return Text(
    label,
    style: theme.labelMedium.override(
      font: GoogleFonts.sourceSans3(),
      fontSize: 15.0,
      fontWeight: FontWeight.w500,
      color: theme.secondaryText,
    ),
  );
}

class _SheetHandle extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(0.0, 12.0, 0.0, 0.0),
      child: Container(
        width: 50.0,
        height: 4.0,
        decoration: BoxDecoration(
          color: FlutterFlowTheme.of(context).alternate,
          borderRadius: BorderRadius.circular(8.0),
        ),
      ),
    );
  }
}

class _SheetHeader extends StatelessWidget {
  const _SheetHeader({required this.title, required this.canConfirm, required this.onClose, required this.onConfirm});
  final String title;
  final bool canConfirm;
  final VoidCallback onClose;
  final VoidCallback onConfirm;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Padding(
      padding: const EdgeInsetsDirectional.fromSTEB(16.0, 16.0, 16.0, 0.0),
      child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
        FlutterFlowIconButton(
          borderColor: theme.alternate,
          borderRadius: 10.0,
          borderWidth: 1.0,
          buttonSize: 40.0,
          icon: Icon(Icons.close_rounded, color: theme.secondaryText, size: 20.0),
          onPressed: onClose,
        ),
        Text(
          title,
          style: theme.bodyMedium.override(
            font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w600),
            fontSize: 19.0,
            fontWeight: FontWeight.w600,
          ),
        ),
        FlutterFlowIconButton(
          borderColor: canConfirm ? theme.primary : theme.alternate,
          borderRadius: 10.0,
          borderWidth: 1.0,
          buttonSize: 40.0,
          fillColor: canConfirm ? theme.primary : null,
          icon: Icon(
            Icons.check_rounded,
            color: canConfirm ? theme.info : theme.secondaryText,
            size: 20.0,
          ),
          onPressed: canConfirm ? onConfirm : null,
        ),
      ]),
    );
  }
}

class _DirectoryTextField extends StatelessWidget {
  const _DirectoryTextField({required this.controller, required this.focusNode, required this.onSubmit});
  final TextEditingController controller;
  final FocusNode focusNode;
  final ValueChanged<String> onSubmit;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return Container(
      decoration: BoxDecoration(
        color: theme.primaryBackground,
        borderRadius: BorderRadius.circular(16.0),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16.0, vertical: 4.0),
        child: TextField(
          controller: controller,
          focusNode: focusNode,
          textInputAction: TextInputAction.done,
          onSubmitted: onSubmit,
          decoration: InputDecoration(
            hintText: '~/projects/my-app',
            hintStyle: theme.bodyMedium.override(color: theme.secondaryText.withValues(alpha: 0.5), fontSize: 15.0),
            border: InputBorder.none,
          ),
          style: theme.bodyMedium.override(font: GoogleFonts.firaCode(), fontSize: 15.0),
        ),
      ),
    );
  }
}

/// A project linked to a folder on the selected machine, on one line: icon +
/// name, then the folder in muted mono on the same line (ellipsized from the
/// start so the leaf folder stays readable — the web picker's row), and a
/// plain check on the one the current folder falls under (no accent border or
/// tint — the same quiet selected state as the Tasks pickers). Tapping picks
/// the project's folder.
class _ProjectRow extends StatelessWidget {
  const _ProjectRow({required this.entry, required this.selected, required this.onTap});
  final ProjectPickerEntry entry;
  final bool selected;
  final ValueChanged<String> onTap;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return InkWell(
      onTap: () => onTap(entry.path),
      borderRadius: BorderRadius.circular(12.0),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 12.0),
        decoration: BoxDecoration(
          color: theme.primaryBackground,
          borderRadius: BorderRadius.circular(12.0),
        ),
        child: LayoutBuilder(builder: (context, constraints) {
          return Row(children: [
            TaskProjectIcon(project: entry.project, size: 18.0),
            const SizedBox(width: 10.0),
            Expanded(
              // The two texts share a baseline; the icon and check centre
              // against the pair from the outer row.
              child: Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
                // The name keeps its natural width up to 45% of the row (as
                // on the web) so a long one still leaves the path its tail.
                ConstrainedBox(
                  constraints: BoxConstraints(maxWidth: constraints.maxWidth * 0.45),
                  child: Text(
                    entry.name,
                    style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w500), fontSize: 15.0, fontWeight: FontWeight.w500, color: theme.primaryText),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                const SizedBox(width: 8.0),
                Expanded(
                  child: StartEllipsisText(
                    entry.path,
                    style: theme.bodySmall.override(font: GoogleFonts.firaCode(), fontSize: 12.0, color: theme.secondaryText),
                  ),
                ),
              ]),
            ),
            if (selected) ...[
              const SizedBox(width: 8.0),
              Icon(Icons.check_rounded, color: theme.primaryText, size: 18.0),
            ],
          ]);
        }),
      ),
    );
  }
}

/// A project with no folder on the selected machine yet, under "Project folder not set up on
/// <machine>": icon + name, muted, and a "Set location" hint on the right.
/// Tapping asks where it lives on this machine.
class _UnlinkedProjectRow extends StatelessWidget {
  const _UnlinkedProjectRow({required this.project, required this.onTap});
  final Map<String, dynamic> project;
  final ValueChanged<Map<String, dynamic>> onTap;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return InkWell(
      onTap: () => onTap(project),
      borderRadius: BorderRadius.circular(12.0),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 12.0),
        decoration: BoxDecoration(
          color: theme.primaryBackground,
          borderRadius: BorderRadius.circular(12.0),
        ),
        child: Row(children: [
          Opacity(opacity: 0.6, child: TaskProjectIcon(project: project, size: 18.0)),
          const SizedBox(width: 10.0),
          Expanded(
            child: Text(
              project['name']?.toString() ?? '',
              style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(), fontSize: 15.0, color: theme.secondaryText),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
          ),
          const SizedBox(width: 8.0),
          Text(
            AppLocalizations.of(context).directoryPickerSetLocation,
            style: theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, color: theme.secondaryText.withValues(alpha: 0.8)),
          ),
        ]),
      ),
    );
  }
}

class _RecentDirectoryList extends StatelessWidget {
  const _RecentDirectoryList({required this.directories, required this.onTap});
  final List<String> directories;
  final ValueChanged<String> onTap;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return ListView.separated(
      padding: EdgeInsets.zero,
      shrinkWrap: true,
      itemCount: directories.length,
      separatorBuilder: (_, __) => const SizedBox(height: 8.0),
      itemBuilder: (context, index) {
        final dir = directories[index];
        return InkWell(
          onTap: () => onTap(dir),
          borderRadius: BorderRadius.circular(12.0),
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 12.0, vertical: 12.0),
            decoration: BoxDecoration(
              color: theme.primaryBackground,
              borderRadius: BorderRadius.circular(12.0),
            ),
            child: Row(children: [
              Icon(Icons.folder_open_outlined, color: theme.secondaryText, size: 16.0),
              const SizedBox(width: 10.0),
              Expanded(
                child: Text(
                  dir,
                  style: theme.bodySmall.override(font: GoogleFonts.firaCode(), fontSize: 13.0, color: theme.primaryText),
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ]),
          ),
        );
      },
    );
  }
}
