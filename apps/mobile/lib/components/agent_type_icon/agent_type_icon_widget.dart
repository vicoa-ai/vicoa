import 'package:flutter/material.dart';

import '/flutter_flow/flutter_flow_theme.dart';

// Luminance-weighted grayscale; paired with 50% opacity to gray out the mark of
// a closed/archived session (mirrors the web's `opacity-50 grayscale`).
const List<double> _grayscaleMatrix = <double>[
  0.2126, 0.7152, 0.0722, 0, 0, //
  0.2126, 0.7152, 0.0722, 0, 0, //
  0.2126, 0.7152, 0.0722, 0, 0, //
  0, 0, 0, 1, 0, //
];

// Vicoa draws every agent itself: a two-letter tile for the ones it knows, a
// generated initial for the rest. No third-party artwork ships in the app.
//
// ORDER MATTERS. Matching is `name.contains(mark.match)` over this list in
// order, and 'pi' is a substring of 'copilot', so a bare 'pi' entry placed any
// earlier would swallow Copilot. Keep 'omp'/'oh my pi' ahead of it.
const _agentMarks = [
  _AgentMark(match: 'claude', letters: 'CC', color: Color(0xFF368080)),
  _AgentMark(match: 'codex', letters: 'CX', color: Color(0xFF8F7838)),
  _AgentMark(match: 'opencode', letters: 'OC', color: Color(0xFF7A6AA8)),
  _AgentMark(match: 'gemini', letters: 'GM', color: Color(0xFF388068)),
  _AgentMark(match: 'cursor', letters: 'CU', color: Color(0xFFB05C80)),
  _AgentMark(match: 'copilot', letters: 'CP', color: Color(0xFFA4673A)),
  _AgentMark(match: 'kimi', letters: 'KM', color: Color(0xFF6A70B8)),
  _AgentMark(match: 'hermes', letters: 'HM', color: Color(0xFFB06260)),
  _AgentMark(match: 'antigravity', letters: 'AG', color: Color(0xFF3D7EA6)),
  _AgentMark(match: 'oh my pi', letters: 'OP', color: Color(0xFF5179B0)),
  _AgentMark(match: 'omp', letters: 'OP', color: Color(0xFF5179B0)),
  _AgentMark(match: 'pi', letters: 'PI', color: Color(0xFF7A6AA8)),
];

const String _vicoaMark = 'assets/images/vicoa-logo-no-bg.png';

class _AgentMark {
  final String match;
  final String letters;
  final Color color;
  const _AgentMark({required this.match, required this.letters, required this.color});
}

bool _isVicoa(String? agentTypeName) => agentTypeName?.trim().toLowerCase() == 'vicoa';

_AgentMark? _getMark(String? agentTypeName) {
  if (agentTypeName == null) return null;
  final name = agentTypeName.toLowerCase();
  for (final mark in _agentMarks) {
    if (name.contains(mark.match)) return mark;
  }
  return null;
}

// Generated fallback for every other agent: catalog-added ones and user-defined
// providers (`agents.providers` in ~/.vicoa/config.json). Palette and hash
// mirror `apps/web/lib/project-icons.ts` exactly, so the same custom agent gets
// the same colour on web and mobile.
const List<Color> _generatedAvatarPalette = <Color>[
  Color(0xFF7A6AA8), // violet
  Color(0xFF3D7EA6), // sky
  Color(0xFF388068), // emerald
  Color(0xFFA4673A), // orange
  Color(0xFFB05C80), // pink
  Color(0xFF6A70B8), // indigo
  Color(0xFF368080), // teal
  Color(0xFFB06260), // red
  Color(0xFF8F7838), // amber
  Color(0xFF5179B0), // blue
];

// String hash (hash*31 + charCode), masked to 32 bits unsigned to match
// JavaScript's `>>> 0`.
int _hashIdentity(String seed) {
  var hash = 0;
  for (final unit in seed.runes) {
    hash = (hash * 31 + unit) & 0xFFFFFFFF;
  }
  return hash;
}

Color _generatedAvatarColor(String seed) =>
    _generatedAvatarPalette[_hashIdentity(seed) % _generatedAvatarPalette.length];

String _generatedInitial(String name) {
  final trimmed = name.trim();
  return trimmed.isEmpty ? '\u00B7' : String.fromCharCode(trimmed.runes.first).toUpperCase();
}

/// Whether [AgentTypeIconWidget] has a mark of its own for [agentTypeName],
/// rather than the generated initial. Lets callers fall back to a generic icon
/// when the agent type is unknown.
bool agentTypeHasMark(String? agentTypeName) => _isVicoa(agentTypeName) || _getMark(agentTypeName) != null;

/// Displays an agent type's mark: Vicoa's logo, or a letter tile.
/// Pass [spinning] = true for active sessions to render a thin rotating arc
/// around the mark. Pass [withBackground] = true to wrap the mark in a subtle
/// circular avatar background; the ring (when spinning) hugs that circle's edge.
/// Pass [muted] = true to gray out the glyph (grayscale + 50% opacity) for a
/// closed/archived session.
class AgentTypeIconWidget extends StatelessWidget {
  const AgentTypeIconWidget({
    super.key,
    required this.agentTypeName,
    this.size = 14.0,
    this.spinning = false,
    this.withBackground = false,
    this.muted = false,
  });

  final String? agentTypeName;
  final double size;
  final bool spinning;
  final bool withBackground;
  final bool muted;

  static const double ringPadding = 13.0;
  static const double _ringStroke = 1.5;

  @override
  Widget build(BuildContext context) {
    if (_isVicoa(agentTypeName)) {
      // The bitmap carries ~1/3 transparent padding, so scale it up to fill `size`.
      return _buildWrapped(
        context,
        Transform.scale(scale: 1.45, child: Image.asset(_vicoaMark, width: size, height: size)),
      );
    }

    final name = agentTypeName;
    if (name == null || name.trim().isEmpty) return const SizedBox.shrink();
    final mark = _getMark(name);
    return _buildWrapped(
      context,
      _letterTile(
        mark?.letters ?? _generatedInitial(name),
        mark?.color ?? _generatedAvatarColor(name.toLowerCase()),
      ),
    );
  }

  Widget _letterTile(String letters, Color color) => Container(
        width: size,
        height: size,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: color,
          borderRadius: BorderRadius.circular(size * 0.24),
        ),
        child: Text(
          letters,
          maxLines: 1,
          softWrap: false,
          // Part of the drawing, so it does not grow with the system font size.
          textScaler: TextScaler.noScaling,
          style: TextStyle(
            color: Colors.white,
            fontWeight: FontWeight.w600,
            fontSize: size * (letters.length > 1 ? 0.48 : 0.56),
            letterSpacing: 0,
            height: 1,
          ),
        ),
      );

  /// Applies the shared presentation — muted grayscale, the avatar circle and
  /// the spinning ring — to [glyph].
  Widget _buildWrapped(BuildContext context, Widget glyph) {
    final svg = muted
        ? Opacity(
            opacity: 0.5,
            child: ColorFiltered(
              colorFilter: const ColorFilter.matrix(_grayscaleMatrix),
              child: glyph,
            ),
          )
        : glyph;

    if (withBackground) {
      final circleSize = size + ringPadding * 2;
      return SizedBox(
        width: circleSize,
        height: circleSize,
        child: Stack(
          alignment: Alignment.center,
          children: [
            Container(
              width: circleSize,
              height: circleSize,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: FlutterFlowTheme.of(context)
                    .primaryText
                    .withValues(alpha: 0.06),
              ),
            ),
            svg,
            if (spinning)
              SizedBox(
                width: circleSize,
                height: circleSize,
                child: CircularProgressIndicator(
                  strokeWidth: _ringStroke,
                  valueColor: AlwaysStoppedAnimation<Color>(
                    FlutterFlowTheme.of(context).secondaryText.withValues(
                          alpha: Theme.of(context).brightness == Brightness.light
                              ? 0.4
                              : 0.6,
                        ),
                  ),
                ),
              ),
          ],
        ),
      );
    }

    if (!spinning) return svg;

    final outerSize = size + ringPadding * 2;
    return SizedBox(
      width: outerSize,
      height: outerSize,
      child: Stack(
        alignment: Alignment.center,
        children: [
          SizedBox(
            width: outerSize,
            height: outerSize,
            child: CircularProgressIndicator(
              strokeWidth: _ringStroke,
              valueColor: AlwaysStoppedAnimation<Color>(
                FlutterFlowTheme.of(context).secondaryText.withValues(alpha: 0.4),
              ),
            ),
          ),
          svg,
        ],
      ),
    );
  }
}
