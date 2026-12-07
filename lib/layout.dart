import 'dart:math' as math;

import 'package:flutter/widgets.dart';

/// Responsive layout breakpoints for portrait monitors and narrow windows.
///
/// Desktop landscape viewports (width >= height and >= 1040px wide) keep the
/// original layout intact; portrait monitors (1080x1920, 1440x2560, etc.) and
/// narrow windows adapt to vertical, full-width layouts down to 460x600.
abstract final class Breakpoints {
  /// Below this width, the mini player collapses into a single compact pill
  /// and the left rail moves to the bottom bar even in non-portrait aspect.
  static const tight = 680.0;

  /// Below this width, two-column pages (Album, Artist, Settings) stack
  /// vertically and dense tables drop secondary columns.
  static const compact = 920.0;

  /// Below this width, wider split views (Playlist, Profile, Now Playing)
  /// switch from side-by-side to vertical layout.
  static const wideSplit = 1040.0;
}

/// True when the viewport is noticeably taller than wide (e.g. 9:16 portrait
/// monitor at any resolution, including 1080x1920 or 1440x2560).
bool isPortraitAspect(Size size) =>
    size.width > 0 && size.height > size.width * 1.12;

/// True when the viewport is portrait-oriented or narrow enough to warrant a
/// vertical layout.
bool isPortraitSize(Size size) =>
    isPortraitAspect(size) || size.width < Breakpoints.compact;

/// True when the surrounding window/viewport has a portrait aspect ratio.
bool isPortraitViewport(BuildContext context) {
  final size = MediaQuery.maybeSizeOf(context);
  return size != null && isPortraitAspect(size);
}

/// True when navigation should move from the 72px left rail to the bottom bar
/// (either a narrow window or a full portrait monitor where a 2000px vertical
/// rail leaves an empty strip on the left).
bool useBottomNav(Size size) =>
    size.width < Breakpoints.tight || isPortraitAspect(size);

/// True when a page should use vertical stacked layout instead of desktop
/// side-by-side columns (either narrow width OR a portrait monitor).
bool useVerticalLayout(
  BuildContext context,
  double width, {
  double threshold = Breakpoints.compact,
}) => width < threshold || isPortraitViewport(context);

/// True for narrow windows where dense horizontal controls must collapse.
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

/// Automatic UI zoom factor for high-resolution portrait monitors (such as
/// 1080x1920 or 1440x2560 at 100% OS scaling) so typography, artwork, cards,
/// and controls scale up crisply to fill the vertical canvas instead of looking
/// tiny in empty space.
///
/// Landscape screens and compact portrait windows (<= 780px logical width) stay
/// at 1.0x.
double portraitUiScale(Size size) {
  if (!isPortraitAspect(size)) return 1.0;
  if (size.width <= 960) return 1.0;
  return (size.width / 960.0).clamp(1.0, 1.36);
}

/// Applies [portraitUiScale] uniformly above the root [Overlay] so the entire
/// app (pages, bottom nav, mini player, Now Playing, menus, and dialogs) scales
/// cleanly with razor-sharp vector resolution on tall high-DPI portrait displays.
class PortraitScaleFrame extends StatelessWidget {
  const PortraitScaleFrame({super.key, required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    final scale = portraitUiScale(mq.size);
    if (scale <= 1.001) return child;
    final virtualSize = Size(mq.size.width / scale, mq.size.height / scale);
    return Align(
      alignment: Alignment.topLeft,
      child: Transform.scale(
        scale: scale,
        alignment: Alignment.topLeft,
        child: SizedBox(
          width: virtualSize.width,
          height: virtualSize.height,
          child: MediaQuery(
            data: mq.copyWith(
              size: virtualSize,
              devicePixelRatio: mq.devicePixelRatio * scale,
            ),
            child: child,
          ),
        ),
      ),
    );
  }
}
