import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:google_fonts/google_fonts.dart';

import '/components/start_ellipsis_text.dart';
import '/custom_code/actions/rpc_files.dart';
import '/flutter_flow/flutter_flow_theme.dart';
import '/l10n/app_localizations.dart';

/// Browse the folders under a machine's home, one level at a time, through the
/// daemon's `list-files` RPC — the "Set up" sheet's stand-in for a folder
/// picker, which the phone can't offer for another computer.
///
/// Choosing and opening are separate, as on the web: tapping a folder selects
/// it, its arrow opens it, and "Use this folder" hands the choice back
/// ([onChoose]). With nothing selected the choice is the folder that is open.
/// The breadcrumb goes back up.
///
/// Rooted at `~`: the RPC refuses to list outside the folder it is given, and
/// the home is where projects live. A folder elsewhere is typed instead.
/// Hidden folders are left out to keep the list to likely checkouts.
class MachineFolderBrowser extends StatefulWidget {
  const MachineFolderBrowser({
    super.key,
    required this.machineId,
    required this.start,
    required this.onChoose,
    required this.call,
  });

  final String machineId;

  /// Where to open, relative to the home; falls back to the home itself when
  /// that folder can't be listed.
  final String start;

  /// The folder the user confirmed, as `~/…`.
  final ValueChanged<String> onChoose;

  final RpcCaller call;

  @override
  State<MachineFolderBrowser> createState() => _MachineFolderBrowserState();
}

class _MachineFolderBrowserState extends State<MachineFolderBrowser> {
  late String _dir = widget.start;
  // The folder tapped in the list, relative to the home; null means the open
  // folder itself is the choice.
  String? _selected;
  List<String>? _folders;
  bool _failed = false;
  int _loadToken = 0;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  /// List [_dir] again, the old listing cleared meanwhile.
  void _reload() {
    setState(() {
      _folders = null;
      _failed = false;
    });
    _fetch();
  }

  Future<void> _fetch() async {
    final token = ++_loadToken;
    final dir = _dir;
    try {
      final folders = await rpcListHomeFolders(call: widget.call, machineId: widget.machineId, dir: dir);
      if (!mounted || token != _loadToken) return;
      setState(() => _folders = folders);
    } catch (e) {
      if (!mounted || token != _loadToken) return;
      // A suggested start that doesn't exist here: open the home instead.
      if (dir.isNotEmpty && e is FileOpsException && e.code == 'path_not_found') {
        _dir = '';
        _reload();
        return;
      }
      setState(() => _failed = true);
    }
  }

  void _open(String next) {
    HapticFeedback.selectionClick();
    _dir = next;
    _selected = null;
    _reload();
  }

  static String _homePath(String below) => below.isEmpty ? '~' : '~/$below';

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final l10n = AppLocalizations.of(context);
    final segments = _dir.isEmpty ? const <String>[] : _dir.split('/');
    final crumbStyle = theme.bodySmall.override(font: GoogleFonts.firaCode(), fontSize: 12.0, color: theme.secondaryText);
    final noteStyle = theme.bodySmall.override(font: GoogleFonts.sourceSans3(), fontSize: 13.0, color: theme.secondaryText);

    Widget crumb(String label, String target, {bool current = false}) => InkWell(
          onTap: () => _open(target),
          borderRadius: BorderRadius.circular(6.0),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4.0, vertical: 4.0),
            child: Text(label, style: current ? crumbStyle.copyWith(color: theme.primaryText) : crumbStyle),
          ),
        );

    final Widget body;
    if (_failed) {
      body = Padding(padding: const EdgeInsets.all(12.0), child: Text(l10n.projectLocationListFailed, style: noteStyle));
    } else if (_folders == null) {
      body = Padding(
        padding: const EdgeInsets.all(12.0),
        child: Center(
          child: SizedBox(
            width: 18.0,
            height: 18.0,
            child: CircularProgressIndicator(strokeWidth: 2.0, valueColor: AlwaysStoppedAnimation<Color>(theme.secondaryText)),
          ),
        ),
      );
    } else if (_folders!.isEmpty) {
      body = Padding(padding: const EdgeInsets.all(12.0), child: Text(l10n.projectLocationNoFolders, style: noteStyle));
    } else {
      final folders = _folders!;
      body = ListView.builder(
        padding: const EdgeInsets.symmetric(vertical: 4.0),
        shrinkWrap: true,
        itemCount: folders.length,
        itemBuilder: (context, index) {
          final name = folders[index];
          final path = _dir.isEmpty ? name : '$_dir/$name';
          final selected = _selected == path;
          return Container(
            margin: const EdgeInsets.symmetric(horizontal: 4.0),
            decoration: BoxDecoration(
              color: selected ? theme.primaryText.withValues(alpha: 0.08) : Colors.transparent,
              borderRadius: BorderRadius.circular(8.0),
            ),
            child: Row(children: [
              Expanded(
                child: InkWell(
                  borderRadius: BorderRadius.circular(8.0),
                  onTap: () {
                    HapticFeedback.selectionClick();
                    setState(() => _selected = path);
                  },
                  child: Semantics(
                    selected: selected,
                    button: true,
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(8.0, 10.0, 4.0, 10.0),
                      child: Row(children: [
                        Icon(Icons.folder_outlined, color: theme.secondaryText, size: 18.0),
                        const SizedBox(width: 10.0),
                        Expanded(
                          child: Text(
                            name,
                            style: theme.bodyMedium.override(font: GoogleFonts.firaCode(), fontSize: 13.0, color: theme.primaryText),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                        if (selected) Icon(Icons.check_rounded, color: theme.primaryText, size: 18.0),
                      ]),
                    ),
                  ),
                ),
              ),
              IconButton(
                tooltip: l10n.projectLocationOpenFolder(name),
                onPressed: () => _open(path),
                visualDensity: VisualDensity.compact,
                icon: Icon(Icons.chevron_right_rounded, color: theme.secondaryText, size: 20.0),
              ),
            ]),
          );
        },
      );
    }

    final chosen = _homePath(_selected ?? _dir);
    final ready = !_failed && _folders != null;

    return Container(
      decoration: BoxDecoration(
        color: theme.primaryBackground,
        borderRadius: BorderRadius.circular(12.0),
      ),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        // The breadcrumb scrolls sideways and opens on its tail, so the folder
        // being listed stays in view however deep it is.
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          reverse: true,
          padding: const EdgeInsets.symmetric(horizontal: 8.0, vertical: 4.0),
          child: Row(children: [
            crumb('~', '', current: segments.isEmpty),
            for (var i = 0; i < segments.length; i++) ...[
              Icon(Icons.chevron_right_rounded, color: theme.secondaryText.withValues(alpha: 0.6), size: 14.0),
              crumb(segments[i], segments.sublist(0, i + 1).join('/'), current: i == segments.length - 1),
            ],
          ]),
        ),
        ConstrainedBox(constraints: const BoxConstraints(maxHeight: 240.0), child: body),
        Padding(
          padding: const EdgeInsets.fromLTRB(12.0, 4.0, 8.0, 8.0),
          child: Row(children: [
            Expanded(child: StartEllipsisText(chosen, style: crumbStyle)),
            const SizedBox(width: 8.0),
            TextButton(
              onPressed: ready
                  ? () {
                      HapticFeedback.lightImpact();
                      widget.onChoose(chosen);
                    }
                  : null,
              style: TextButton.styleFrom(
                backgroundColor: theme.primaryText.withValues(alpha: ready ? 0.10 : 0.04),
                foregroundColor: theme.primaryText,
                padding: const EdgeInsets.symmetric(horizontal: 12.0),
                minimumSize: const Size(0, 36.0),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10.0)),
              ),
              child: Text(l10n.projectLocationUseThisFolder, style: theme.bodyMedium.override(font: GoogleFonts.sourceSans3(fontWeight: FontWeight.w600), fontSize: 14.0, fontWeight: FontWeight.w600)),
            ),
          ]),
        ),
      ]),
    );
  }
}
