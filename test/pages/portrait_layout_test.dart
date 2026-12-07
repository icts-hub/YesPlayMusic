import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:yesplaymusic/data.dart';
import 'package:yesplaymusic/music/models.dart' as m;
import 'package:yesplaymusic/pages/now_playing.dart';
import 'package:yesplaymusic/pages/playlist.dart';
import 'package:yesplaymusic/pages/settings.dart';
import 'package:yesplaymusic/shell.dart';
import 'package:yesplaymusic/state.dart';

import 'pages_smoke_test.dart' show appFor, prepareEnv;

Future<void> _pumpFrames(WidgetTester t) async {
  for (var i = 0; i < 8; i++) {
    await t.pump(const Duration(milliseconds: 80));
  }
}

void main() {
  late AppState app;

  setUpAll(prepareEnv);

  setUp(() {
    app = AppState();
    final tracks = [
      for (var i = 1; i <= 6; i++)
        Track.of(
          m.Track(
            id: 't$i',
            name: 'Portrait Song Title $i — A Moderately Long Track Name',
            artists: [m.Artist(id: 'a$i', name: 'Artist Name $i')],
            album: m.Album(id: 'al1', name: 'Album Collection $i'),
            duration: (190 + i) * 1000,
            source: 'local',
          ),
        ),
    ];
    app.playList(tracks, name: 'Portrait Test Queue');
    app.togglePlay(); // stay paused so no audio backend is needed
  });

  tearDown(() => app.dispose());

  Future<void> bootAt(
    WidgetTester t,
    Size size, {
    Widget child = const Shell(),
  }) async {
    t.view.physicalSize = size;
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    await t.pumpWidget(appFor(app, child: child));
    await _pumpFrames(t);
    expect(t.takeException(), isNull);
  }

  testWidgets('tight portrait (480x900) switches Shell to bottom nav + compact mini player', (
    t,
  ) async {
    await bootAt(t, const Size(480, 900));
    expect(find.byKey(const ValueKey('bottom-nav-bar')), findsOneWidget);
    expect(find.byKey(const ValueKey('mini-compact-pill')), findsOneWidget);
    expect(find.byType(Rail), findsNothing);
  });

  testWidgets('portrait monitor (864x1536) keeps Rail and adapts MiniPlayer without overflow', (
    t,
  ) async {
    await bootAt(t, const Size(864, 1536));
    expect(find.byType(Rail), findsOneWidget);
    expect(find.byKey(const ValueKey('bottom-nav-bar')), findsNothing);
    expect(find.byKey(const ValueKey('mini-now-seg')), findsOneWidget);
  });

  testWidgets('landscape desktop (1440x900) preserves Rail and full MiniPlayer', (
    t,
  ) async {
    await bootAt(t, const Size(1440, 900));
    expect(find.byType(Rail), findsOneWidget);
    expect(find.byKey(const ValueKey('bottom-nav-bar')), findsNothing);
    expect(find.byKey(const ValueKey('mini-compact-pill')), findsNothing);
  });

  testWidgets('NowPlayingPage renders cleanly in tight (480x900) and tall (864x1536) portrait', (
    t,
  ) async {
    for (final size in const [Size(480, 900), Size(864, 1536)]) {
      app.setNpTab(NpTab.lyrics);
      await bootAt(t, size, child: const NowPlayingPage());
      app.setNpTab(NpTab.queue);
      await _pumpFrames(t);
      expect(t.takeException(), isNull);
    }
  });

  testWidgets('PlaylistPage adapts cleanly in tight (480x900) and portrait (864x1536)', (
    t,
  ) async {
    final data = PlaylistData(
      name: 'Late Night Vertical Driving Playlist With Long Title',
      owner: 'Test User',
      description: 'A portrait-screen test playlist description.',
      cover: '',
      count: 4,
      rows: [
        for (var i = 1; i <= 4; i++)
          (
            track: Track(
              title: 'Playlist Track $i',
              artist: 'Artist $i',
              album: 'Album $i',
              seconds: 240 + i,
              cover: '',
            ),
            added: '2026-12-01',
          ),
      ],
    );
    for (final size in const [Size(480, 900), Size(864, 1536)]) {
      await bootAt(t, size, child: PlaylistPage(data: data));
    }
  });

  testWidgets('SettingsPage renders all tabs cleanly at 480x900 and 864x1536', (
    t,
  ) async {
    for (final size in const [Size(480, 900), Size(864, 1536)]) {
      for (final tab in SettingsTab.values) {
        openSettings(app, tab);
        await bootAt(t, size, child: const SettingsPage());
      }
    }
  });
}
