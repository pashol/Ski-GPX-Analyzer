# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build and Development Commands

### Web Development
```bash
npm install          # Install dependencies
npm run dev          # Start development server (Vite)
npm run build        # TypeScript check + production build
npm run preview      # Preview production build locally
```

### Android Development

Use `npm run cap:add` on fresh checkouts for the recording service, permissions and icon.
Use `npm run check:android` to validate the generated project before device testing.
```bash
npm run build:android     # Build web app and sync to Android
npm run android:studio    # Open project in Android Studio
npx cap sync android      # Sync web assets to Android
```

**NEVER use `npm run android:dev` or `cap run android`** — `gradlew` is not in PATH and these always fail at the Gradle step.

Correct build process:
1. `npm run build` — TypeScript check + Vite build
2. `npx cap sync android` — sync web assets to Android
3. `cd android && ./gradlew assembleDebug` (or `assembleRelease`) — build APK
4. APK output: `android/app/build/outputs/apk/debug/app-debug.apk`

See `README.md` for Android setup. Use Node 22.12+; `npm run check:capacitor` checks config types.

Use `npm run test:run` (Vitest/jsdom). `npm run test:reference` is opt-in for private GPX files only.

## Architecture Overview

This is a **React 18 + TypeScript + Vite + Capacitor** application for analyzing ski GPX files on web and Android.

### Platform Support
- **Web**: Standard web browser deployment
- **Android**: Native Android app via Capacitor (API 30+, Android 11+)
  - Portrait-only orientation
  - Native file picker for GPX/FIT files
  - Intent filters for opening files from other apps
  - Capacitor Preferences for persistent storage
  - Hardware-accelerated WebView

### Data Flow

1. **GPX Parsing** (`src/utils/gpxParser.ts`): Parses GPX XML into `GPXData` containing:
   - `TrackPoint[]`: Individual GPS points with lat/lon/ele/time and computed speed/slope
   - `GPXStats`: Aggregated statistics (distance, speed, elevation, duration)
   - `Run[]`: Automatically detected ski runs (descending segments)

2. **Run Detection** (`src/utils/skiAnalysis.ts`): shared GPX/FIT/live analysis with gap filtering,
   time and distance windows, climb-based run separation and active-time ski speed.
   `RecordingContext` uses `src/platform/recordingRepository.ts` for serialized private checkpoints,
   recovery and durable session JSON. Public export follows local save.

3. **State Management**: Single `App.tsx` component manages:
   - `gpxData`: Parsed GPX data
   - `activeTab`: Current view (track/map/analysis/profile/run-detail)
   - `selectedRun`: Currently selected run for detail view

### Feature Views (src/features/)

- **TrackView**: Overview with stats cards and run list
- **MapView**: Leaflet map with per-point speed-colored run overlays, lift segment coloring, run popup with point-level data, OpenSnowMap piste layer
- **AnalysisView**: Speed/elevation charts and statistics
- **ProfileView**: Elevation profile visualization
- **RunDetailView**: Individual run analysis

### Key Patterns

- **Leaflet**: Bundled via npm (not CDN), loaded in `src/utils/leafletLoader.ts`, exposed as `window.L`
- **Platform Detection**: `Capacitor.isNativePlatform()` to differentiate web vs native
- **File Handling**:
  - Web: Standard HTML file input
  - Android: Native file picker via `@capawesome/capacitor-file-picker`
- **Storage**:
  - Web: localStorage
  - Android: Capacitor Preferences API
- **Unit Conversion**: Utilities in `gpxParser.ts` (metric/imperial)
- **Speed Color Gradient**: HSL-based, green (slow) to red (fast), 80 km/h floor; applied per-segment (point-by-point) on run overlays
- **Map Track Rendering**: Lift/transit segments in gray (`#94a3b8`); run segments as individual per-point polylines with speed colors; selected run as solid cyan
- **Run Popup**: Transparent wide hit-polyline per run (only created for the active run when one is selected); shows speed, elevation, heart rate, and distance from run start; uses `window.__onRunSelect` / `window.__mapRuns` globals for the "View details →" button since Leaflet popups are plain HTML strings
- **Distance Calculation**: Haversine formula (local copy in `MapView.tsx`)

### Capacitor Integration (`src/platform/`)

- `nativeInit.ts`: Initializes status bar, splash screen, network monitoring
- `filePicker.ts`: Native file picker abstraction
- `persistence.ts`: Platform-aware storage (localStorage/Capacitor Preferences)
- `networkMonitor.ts`: Network connectivity detection
- `leafletLoader.ts`: Bundles Leaflet and fixes marker icon paths
