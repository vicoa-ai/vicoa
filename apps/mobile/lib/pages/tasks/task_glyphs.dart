import 'dart:math' as math;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

import '/backend/supabase/supabase.dart';
import '/custom_code/actions/vicoa_api_config.dart';
import '/custom_code/utils/task_utils.dart' as tutils;
import '/flutter_flow/flutter_flow_theme.dart';

/// Flutter twins of the web dashboard's task glyphs
/// (`apps/web/components/dashboard/task-ui.tsx`), drawn in the same 16×16
/// frame so the two read alike. Status: open work is a ring whose middle
/// fills as the task advances, Backlog the ring in dashes, Blocked a bar
/// across it, Cancelled a cross, Done a solid disc with a check. Priority:
/// four rising bars lit from the left, or a flat dash for none. Each takes a
/// single accent colour.

class TaskStatusIcon extends StatelessWidget {
  const TaskStatusIcon({super.key, required this.status, this.size = 14.0});

  final String status;
  final double size;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return SizedBox(
      width: size,
      height: size,
      child: CustomPaint(
        painter: _StatusPainter(status, tutils.taskStatusColor(status, theme)),
      ),
    );
  }
}

class _StatusPainter extends CustomPainter {
  _StatusPainter(this.status, this.color);

  final String status;
  final Color color;

  /// Share of the middle filled in, by status (open statuses only).
  static const _fill = {'in_progress': 0.5, 'in_review': 0.75};

  @override
  void paint(Canvas canvas, Size size) {
    final u = size.width / 16.0; // one unit of the web's 16×16 viewBox
    final mid = Offset(8 * u, 8 * u);
    Paint line(Color c, double width) => Paint()
      ..color = c
      ..style = PaintingStyle.stroke
      ..strokeWidth = width * u
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..isAntiAlias = true;
    final solid = Paint()
      ..color = color
      ..style = PaintingStyle.fill
      ..isAntiAlias = true;
    final mark = line(color, 1.6);

    if (status == 'done') {
      canvas.drawCircle(mid, 7 * u, solid);
      canvas.drawPath(
        Path()
          ..moveTo(5.1 * u, 8.2 * u)
          ..lineTo(7.05 * u, 10.15 * u)
          ..lineTo(10.9 * u, 6.1 * u),
        line(Colors.white, 1.6),
      );
      return;
    }

    // The ring: inset by half its 1.75 stroke so its outer edge sits at 7.
    final ring = Rect.fromCircle(center: mid, radius: (7 - 0.875) * u);
    final ringPaint = line(color, 1.75)..strokeCap = StrokeCap.butt;
    if (status == 'backlog') {
      // Twelve dashes, each as long as the gap after it.
      const step = 2 * math.pi / 12;
      for (var i = 0; i < 12; i++) {
        canvas.drawArc(ring, i * step, step / 2, false, ringPaint);
      }
    } else {
      canvas.drawOval(ring, ringPaint);
    }

    final fill = _fill[status];
    if (fill != null) {
      canvas.drawArc(Rect.fromCircle(center: mid, radius: 3.6 * u), -math.pi / 2, 2 * math.pi * fill, true, solid);
    }

    switch (status) {
      case 'blocked':
        canvas.drawLine(Offset(5 * u, 8 * u), Offset(11 * u, 8 * u), mark);
        break;
      case 'cancelled':
        canvas.drawLine(Offset(5.75 * u, 5.75 * u), Offset(10.25 * u, 10.25 * u), mark);
        canvas.drawLine(Offset(10.25 * u, 5.75 * u), Offset(5.75 * u, 10.25 * u), mark);
        break;
    }
  }

  @override
  bool shouldRepaint(_StatusPainter old) =>
      old.status != status || old.color != color;
}

class TaskPriorityIcon extends StatelessWidget {
  const TaskPriorityIcon({super.key, required this.priority, this.size = 14.0});

  final String priority;
  final double size;

  @override
  Widget build(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    return SizedBox(
      width: size,
      height: size,
      child: CustomPaint(
        painter: _PriorityPainter(
          tutils.taskPriorityBars(priority),
          tutils.taskPriorityColor(priority, theme),
          theme.secondaryText,
        ),
      ),
    );
  }
}

class _PriorityPainter extends CustomPainter {
  _PriorityPainter(this.level, this.color, this.mutedColor);

  /// How many of the four bars are lit (0 = no priority).
  final int level;
  final Color color;
  final Color mutedColor;

  @override
  void paint(Canvas canvas, Size size) {
    final u = size.width / 16.0; // one unit of the web's 16×16 viewBox

    if (level == 0) {
      canvas.drawLine(
        Offset(3.5 * u, 8 * u),
        Offset(12.5 * u, 8 * u),
        Paint()
          ..color = mutedColor
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.6 * u
          ..strokeCap = StrokeCap.round
          ..isAntiAlias = true,
      );
      return;
    }

    // Bars 2.6 wide, 3.8 apart, standing on y = 14.5; bar n is 1 + 3n tall.
    for (var bar = 1; bar <= 4; bar++) {
      final height = 1.0 + bar * 3;
      final left = 1 + (bar - 1) * 3.8;
      canvas.drawRRect(
        RRect.fromRectAndRadius(
          Rect.fromLTWH(left * u, (14.5 - height) * u, 2.6 * u, height * u),
          Radius.circular(0.8 * u),
        ),
        Paint()
          ..color = color.withValues(alpha: bar <= level ? 1.0 : 0.22)
          ..style = PaintingStyle.fill
          ..isAntiAlias = true,
      );
    }
  }

  @override
  bool shouldRepaint(_PriorityPainter old) =>
      old.level != level || old.color != color || old.mutedColor != mutedColor;
}

/// A project's icon, in the web `ProjectIcon`'s fallback order: the uploaded /
/// git-seeded image (`icon_image_uri`, fetched with the bearer like an
/// attachment) → the emoji `icon` → a muted lucide folder → a dashed square
/// when there is no project at all ("No project"; not a dashed circle, which
/// is the Backlog status).
class TaskProjectIcon extends StatelessWidget {
  const TaskProjectIcon({
    super.key,
    required this.project,
    this.size = 14.0,
    this.open = false,
  });

  final dynamic project;
  final double size;

  /// Draws the default folder open, for an expanded Home project group (the
  /// web's `ProjectIcon open`). No effect on an image or emoji.
  final bool open;

  /// The web's 3px radius at its 14px default, scaled with the icon.
  double get _radius => size * 3 / 14;

  @override
  Widget build(BuildContext context) {
    final fallback = _fallback(context);
    final imageUrl = _imageUrl();
    if (imageUrl == null) return fallback;
    final token = SupaFlow.client.auth.currentSession?.accessToken ?? '';
    return ClipRRect(
      borderRadius: BorderRadius.circular(_radius),
      child: CachedNetworkImage(
        imageUrl: imageUrl,
        httpHeaders: {'Authorization': 'Bearer $token'},
        width: size,
        height: size,
        fit: BoxFit.cover,
        // The folder stands in while the bytes load — and stays if they never
        // arrive — since a spinner this small would only flicker.
        placeholder: (context, _) => fallback,
        errorWidget: (context, _, __) => fallback,
      ),
    );
  }

  /// `GET /projects/{id}/icon`, cache-busted with `updated_at` the way the web
  /// does: the served URL is stable across replacements, so the version is
  /// what makes a new upload show up.
  String? _imageUrl() {
    if (tutils.projectIconImageUri(project) == null) return null;
    final id = tutils.projectId(project);
    if (id.isEmpty) return null;
    final version = tutils.projectUpdatedAt(project);
    final query =
        version == null ? '' : '?v=${Uri.encodeQueryComponent(version)}';
    return '${getVicoaApiBaseUrl()}/api/v1/projects/$id/icon$query';
  }

  Widget _fallback(BuildContext context) {
    final theme = FlutterFlowTheme.of(context);
    final emoji = tutils.projectIcon(project);
    if (emoji != null) {
      return SizedBox(
        width: size,
        height: size,
        child: Center(
          child: Text(emoji,
              style: TextStyle(fontSize: size * 0.85, height: 1.0)),
        ),
      );
    }
    if (project != null) {
      return CustomPaint(
        size: Size.square(size),
        painter: ProjectFolderPainter(open: open, color: theme.secondaryText),
      );
    }
    return CustomPaint(
      size: Size.square(size),
      painter: _DashedSquarePainter(color: theme.secondaryText),
    );
  }
}

/// lucide's `folder` / `folder-open` (the web `ProjectIcon`'s defaults) in
/// their 24×24 space, stroke 2, round caps and joins. Drawn rather than taken
/// from Material, whose open folder is indistinguishable from the closed one
/// at header sizes.
class ProjectFolderPainter extends CustomPainter {
  ProjectFolderPainter({required this.open, required this.color});

  final bool open;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 24;
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2 * s
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    final path = Path();
    void move(double x, double y) => path.moveTo(x * s, y * s);
    void line(double x, double y) => path.lineTo(x * s, y * s);
    // A radius-2 corner; `cw` is the SVG sweep flag.
    void arc(double x, double y, {required bool cw}) =>
        path.arcToPoint(Offset(x * s, y * s), radius: Radius.circular(2 * s), clockwise: cw);

    if (open) {
      // m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0
      // 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81
      // 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2
      move(6, 14);
      line(7.5, 11.1);
      arc(9.24, 10, cw: true);
      line(20, 10);
      arc(21.94, 12.5, cw: true);
      line(20.4, 18.5);
      arc(18.45, 20, cw: true);
      line(4, 20);
      arc(2, 18, cw: true);
      line(2, 5);
      arc(4, 3, cw: true);
      line(7.9, 3);
      arc(9.59, 3.9, cw: true);
      line(10.4, 5.1);
      arc(12.07, 6, cw: false);
      line(18, 6);
      arc(20, 8, cw: true);
      line(20, 10);
    } else {
      // M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2
      // 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z
      move(20, 20);
      arc(22, 18, cw: false);
      line(22, 8);
      arc(20, 6, cw: false);
      line(12.1, 6);
      arc(10.41, 5.1, cw: true);
      line(9.6, 3.9);
      arc(7.93, 3, cw: false);
      line(4, 3);
      arc(2, 5, cw: false);
      line(2, 18);
      arc(4, 20, cw: false);
      path.close();
    }
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(ProjectFolderPainter old) =>
      old.open != open || old.color != color;
}

/// lucide's `square-dashed` (the web's "No project" glyph) in its 24×24 space:
/// four rounded corners plus two dashes per side, stroke 2, round caps.
class _DashedSquarePainter extends CustomPainter {
  _DashedSquarePainter({required this.color});

  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 24;
    final paint = Paint()
      ..color = color
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2 * s
      ..strokeCap = StrokeCap.round;
    Offset p(double x, double y) => Offset(x * s, y * s);
    // Corners: quarter arcs of radius 2 around (5,5), (19,5), (19,19), (5,19).
    for (final (cx, cy, start) in [
      (5.0, 5.0, math.pi),
      (19.0, 5.0, -math.pi / 2),
      (19.0, 19.0, 0.0),
      (5.0, 19.0, math.pi / 2),
    ]) {
      canvas.drawArc(Rect.fromCircle(center: p(cx, cy), radius: 2 * s), start,
          math.pi / 2, false, paint);
    }
    for (final at in [9.0, 14.0]) {
      canvas.drawLine(p(at, 3), p(at + 1, 3), paint);
      canvas.drawLine(p(at, 21), p(at + 1, 21), paint);
      canvas.drawLine(p(3, at), p(3, at + 1), paint);
      canvas.drawLine(p(21, at), p(21, at + 1), paint);
    }
  }

  @override
  bool shouldRepaint(_DashedSquarePainter old) => old.color != color;
}
