import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:yesplaymusic/data.dart';
import 'package:yesplaymusic/layout.dart';
import 'package:yesplaymusic/music/models.dart' as m;
import 'package:yesplaymusic/pages/home_sections.dart';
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

  testWidgets(
    'tight portrait (480x900) switches Shell to bottom nav + compact mini player',
    (t) async {
      await bootAt(t, const Size(480, 900));
      expect(find.byKey(const ValueKey('bottom-nav-bar')), findsOneWidget);
      expect(find.byKey(const ValueKey('mini-compact-pill')), findsOneWidget);
      expect(find.byType(Rail), findsNothing);
    },
  );

  testWidgets(
    '1080p portrait monitor (1080x1920) uses bottom nav + full segmented MiniPlayer',
    (t) async {
      await bootAt(t, const Size(1080, 1920));
      expect(find.byKey(const ValueKey('bottom-nav-bar')), findsOneWidget);
      expect(find.byType(Rail), findsNothing);
      expect(find.byKey(const ValueKey('mini-now-seg')), findsOneWidget);
      expect(find.byKey(const ValueKey('mini-compact-pill')), findsNothing);
    },
  );

  testWidgets(
    '2K portrait monitor (1440x2560) uses bottom nav + full segmented MiniPlayer',
    (t) async {
      await bootAt(t, const Size(1440, 2560));
      expect(find.byKey(const ValueKey('bottom-nav-bar')), findsOneWidget);
      expect(find.byType(Rail), findsNothing);
      expect(find.byKey(const ValueKey('mini-now-seg')), findsOneWidget);
    },
  );

  testWidgets(
    'landscape desktop (1440x900) preserves Rail and full MiniPlayer',
    (t) async {
      await bootAt(t, const Size(1440, 900));
      expect(find.byType(Rail), findsOneWidget);
      expect(find.byKey(const ValueKey('bottom-nav-bar')), findsNothing);
      expect(find.byKey(const ValueKey('mini-compact-pill')), findsNothing);
    },
  );

  testWidgets(
    'Home Shelf switches to vertical grid on 1080x1920 and 1440x2560 portrait',
    (t) async {
      final section = m.Section(
        title: 'Recommended Playlists',
        style: 'shelf',
        playlists: [
          for (var i = 1; i <= 16; i++)
            m.Playlist(
              id: 'pl$i',
              name: 'Playlist Card $i With Real Multi-Word Title',
              trackCount: 30 + i,
            ),
        ],
      );
      for (final size in const [
        Size(480, 900),
        Size(1080, 1920),
        Size(1440, 2560),
      ]) {
        await bootAt(
          t,
          size,
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Shelf(src: 'test', section: section),
          ),
        );
        expect(
          find.byKey(const ValueKey('portrait-shelf-grid')),
          findsOneWidget,
        );
      }
      // Landscape stays horizontal shelf (no portrait-shelf-grid)
      await bootAt(
        t,
        const Size(1440, 900),
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(40),
          child: Shelf(src: 'test', section: section),
        ),
      );
      expect(find.byKey(const ValueKey('portrait-shelf-grid')), findsNothing);
    },
  );

  testWidgets(
    'Home ChartCards and SongGrid adapt cleanly on 480x900 and 1080x1920',
    (t) async {
      final charts = m.Section(
        title: 'Charts',
        style: 'charts',
        playlists: [
          for (var i = 1; i <= 4; i++)
            m.Playlist(
              id: 'c$i',
              name: 'Top Chart $i',
              subtitle: 'Daily',
              tracks: [
                for (var j = 1; j <= 3; j++)
                  m.Track(
                    id: 'ct-$i-$j',
                    name: 'Chart Track $j',
                    artists: [const m.Artist(id: 'a1', name: 'Singer')],
                  ),
              ],
            ),
        ],
      );
      final songs = m.Section(
        title: 'Songs',
        style: 'songs',
        tracks: [
          for (var i = 1; i <= 14; i++)
            m.Track(
              id: 's$i',
              name: 'Recommended Song $i',
              artists: [const m.Artist(id: 'a1', name: 'Artist')],
              duration: 210000,
            ),
        ],
      );
      for (final size in const [Size(480, 900), Size(1080, 1920)]) {
        await bootAt(
          t,
          size,
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              children: [
                ChartCards(src: 'test', section: charts),
                const SizedBox(height: 24),
                SongGrid(src: 'test', section: songs),
              ],
            ),
          ),
        );
      }
    },
  );

  testWidgets(
    'NowPlayingPage renders cleanly in tight (480x900) and tall (1080x1920, 1440x2560) portrait',
    (t) async {
      for (final size in const [
        Size(480, 900),
        Size(1080, 1920),
        Size(1440, 2560),
      ]) {
        app.setNpTab(NpTab.lyrics);
        await bootAt(t, size, child: const NowPlayingPage());
        app.setNpTab(NpTab.queue);
        await _pumpFrames(t);
        expect(t.takeException(), isNull);
      }
    },
  );

  testWidgets(
    'PlaylistPage adapts cleanly in 480x900, 1080x1920, and 1440x2560 portrait',
    (t) async {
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
      for (final size in const [
        Size(480, 900),
        Size(1080, 1920),
        Size(1440, 2560),
      ]) {
        await bootAt(t, size, child: PlaylistPage(data: data));
      }
    },
  );

  testWidgets(
    'SettingsPage renders all tabs cleanly at 480x900 and 1080x1920',
    (t) async {
      for (final size in const [Size(480, 900), Size(1080, 1920)]) {
        for (final tab in SettingsTab.values) {
          openSettings(app, tab);
          await bootAt(t, size, child: const SettingsPage());
        }
      }
    },
  );

  test('portraitUiScale scales high-res portrait monitors and leaves landscape/narrow at 1.0', () {
    expect(portraitUiScale(const Size(1440, 900)), 1.0);
    expect(portraitUiScale(const Size(1920, 1080)), 1.0);
    expect(portraitUiScale(const Size(480, 900)), 1.0);
    expect(portraitUiScale(const Size(1080, 1920)), closeTo(1080 / 780, 0.001));
    expect(portraitUiScale(const Size(1440, 2560)), closeTo(1440 / 780, 0.001));
  });

  testWidgets(
    'PortraitScaleFrame renders Shell and NowPlaying cleanly at 1440x2560',
    (t) async {
      await bootAt(
        t,
        const Size(1440, 2560),
        child: const PortraitScaleFrame(child: Shell()),
      );
      expect(find.byKey(const ValueKey('bottom-nav-bar')), findsOneWidget);
      await bootAt(
        t,
        const Size(1440, 2560),
        child: const PortraitScaleFrame(child: NowPlayingPage()),
      );
    },
  );
}
