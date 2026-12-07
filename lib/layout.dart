import 'dart:math' as math;

import 'package:flutter/widgets.dart';

/// Responsive layout breakpoints for portrait monitors and narrow windows.
///
/// Desktop landscape widths (>= 1040px, width >= height) keep the original
/// layout intact; narrower or taller windows adapt smoothly down to 460 × 600.
abstract final class Breakpoints {
  /// Below this width, the 72px left navigation rail switches to a bottom bar
  /// and the mini player collapses into a single responsive pill.
  static const tight = 680.0;

  /// Below this width, two-column pages (Album, Artist, Settings) stack
  /// vertically and dense tables drop secondary columns.
  static const compact = 920.0;

  /// Below this width, wider split views (Playlist, Profile, Now Playing)
  /// switch from side-by-side to vertical layout.
  static const wideSplit = 1040.0;
}

/// True when the viewport is portrait-oriented or narrow enough to warrant a
/// vertical layout.
bool isPortraitSize(Size size) =>
    size.height > size.width * 1.02 || size.width < Breakpoints.compact;

/// True for narrow windows where the left rail moves to the bottom bar.
bool isTightWidth(double width) => width < Breakpoints.tight;

/// True for medium-narrow windows where multi-column layouts stack vertically.
bool isCompactWidth(double width) => width < Breakpoints.compact;

/// Horizontal page margin scaled to the available content width.
double pagePadX(double width) {
  if (width < 560) return 16;
  if (width < Breakpoints.compact) return 24;
  return 40;
}

/// Clamps a modal/dialog width to fit comfortably inside the current window.
double clampDialogWidth(BuildContext context, double preferred) {
  final w = MediaQuery.maybeSizeOf(context)?.width ?? 1440;
  return math.min(preferred, math.max(280.0, w - 32));
}
