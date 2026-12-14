
import React, { useState, useEffect } from 'react';
import './App.css';
import { FileUpload } from './components/FileUpload';
import { TabNavigation } from './components/TabNavigation';
import { TrackView } from './features/track/TrackView';
import { MapView } from './features/map/MapView';
import { AnalysisView } from './features/analysis/AnalysisView';
import { ProfileView } from './features/profile/ProfileView';
import { RunDetailView } from './features/run-detail/RunDetailView';
import { GPXData, Run, EMPTY_GPX_DATA } from './utils/gpxParser';
import { recordingRepository as repo } from './platform/recordingRepository';
import { calculateStatsAndRuns } from './utils/gpxParser';
import { parseFile } from './utils/parser';
import { useTranslation } from './i18n';
import { initNativeApp, useAndroidBackButton, usePlatform, persistence, pickFile } from './platform';
import { useRecording } from './contexts/RecordingContext';
import { useScrollDirection } from './hooks/useScrollDirection';
import { Onboarding } from './components/Onboarding';
import { FloatingRecordButton } from './components/FloatingRecordButton';
import { HamburgerMenu } from './components/HamburgerMenu';
import { RecoveryPrompt } from './components/RecoveryPrompt';
import { Analytics } from '@vercel/analytics/react';

export type TabType = 'track' | 'map' | 'analysis' | 'profile' | 'run-detail';

type AppMode = 'onboarding' | 'home' | 'recording' | 'analysis';

function App() {
  const { t } = useTranslation();
  const { isNative } = usePlatform();
  const {
    isRecording, busy, error, pendingFinalization, stopResult, retrySaveRecording, discardRecording,
    startRecording, stopRecording, checkForRecovery, recoverRecording, clearRecovery, quarantineInvalid,
  } = useRecording();
  const scrollDirection = useScrollDirection();
  
  const [gpxData, setGpxData] = useState<GPXData | null>(null);
  const [activeTab, setActiveTab] = useState<TabType>('track');
  const [fileName, setFileName] = useState<string>('');
  const [selectedRun, setSelectedRun] = useState<Run | null>(null);
  const [appMode, setAppMode] = useState<AppMode>('home');
  const [showRecovery, setShowRecovery] = useState(false);
  const [headerHidden, setHeaderHidden] = useState(false);

  const [resumeFailed, setResumeFailed] = useState(false);
  const [ready, setReady] = useState(!isNative);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void initNativeApp();
    async function boot() {
      if (!isNative) return;
      if (await checkForRecovery()) {
        if (active) setShowRecovery(true);
        return;
      }
      const onboarding = await persistence.getItem('onboarding-complete').catch(() => 'unknown');
      const latest = await repo.loadLatestSaved();
      if (!active) return;
      if (latest) {
        const { snapshot, saved } = latest;
        setGpxData({ name: snapshot.locationName ?? saved.sessionId, points: snapshot.points,
          ...calculateStatsAndRuns(snapshot.points) });
        setFileName(saved.gpxPath ?? saved.path);
        setAppMode('analysis');
      } else if (!onboarding) setAppMode('onboarding');
    }
    void boot().catch(() => {
      if (active) setNotice('unreadable');
    }).finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, [isNative, checkForRecovery]);

  // Also handles an automatic stop on critical battery.
  useEffect(() => {
    if (!stopResult || stopResult.status === 'busy') return;
    setShowRecovery(false);
    if (stopResult.status === 'empty') {
      setAppMode('home');
      setGpxData(null);
      return;
    }
    setGpxData(stopResult.data);
    setActiveTab('track');
    setSelectedRun(null);
    setAppMode('analysis');
    if (stopResult.status === 'saved') {
      const { saved } = stopResult;
      setFileName(saved.gpxPath ?? saved.path);
      setNotice(stopResult.exportStatus === 'failed' ? 'exportFailed' : 'savedLocally');
      void persistence.setItem('last-session', JSON.stringify(saved)).catch(console.warn);
    } else setFileName('');
  }, [stopResult]);

  // Handle header auto-hide based on scroll (not during recording)
  useEffect(() => {
    if (isRecording) {
      setHeaderHidden(true);
    } else if (scrollDirection === 'down') {
      setHeaderHidden(true);
    } else if (scrollDirection === 'up') {
      setHeaderHidden(false);
    }
  }, [scrollDirection, isRecording]);

  // Handle back button with recording state
  useAndroidBackButton(
    activeTab, 
    selectedRun, 
    {
      setActiveTab,
      setSelectedRun,
    },
    isRecording
  );

  const handleFileUpload = async (data: GPXData, name: string) => {
    setGpxData(data);
    setFileName(name);
    setActiveTab('track');
    setSelectedRun(null);
    setAppMode('analysis');

    setNotice(null);
  };

  const handleReset = () => {
    setGpxData(null);
    setFileName('');
    setActiveTab('track');
    setSelectedRun(null);
    setAppMode('home');
  };

  const handleRunSelect = (run: Run) => {
    setSelectedRun(run);
    setActiveTab('run-detail');
  };

  const handleRunSelectOnMap = (run: Run) => {
    setSelectedRun(run);
    setActiveTab('map');
  };

  const handleBackFromRun = () => {
    setSelectedRun(null);
    setActiveTab('track');
  };

  const handleStartRecording = async () => {
    setNotice(null);
    if (await startRecording()) {
      setAppMode('recording');
      setGpxData(EMPTY_GPX_DATA);
      setActiveTab('track');
    } else if (await checkForRecovery()) setShowRecovery(true);
  };

  const handleOnboardingComplete = () => {
    setAppMode('home');
  };

  const handleResumeRecovery = async () => {
    const result = await recoverRecording();
    setResumeFailed(result.status !== 'resumed');
    if (result.status === 'resumed') {
      setShowRecovery(false);
      setAppMode('recording');
      setGpxData(EMPTY_GPX_DATA);
    }
  };

  const handleDiscardRecovery = async () => {
    try {
      await clearRecovery();
      setShowRecovery(await checkForRecovery());
    } catch { setResumeFailed(true); }
  };

  const handleOpenFile = async (data: GPXData, name: string) => {
    await handleFileUpload(data, name);
  };

  // Wrapper for hamburger menu to pick and open a file
  const handleHamburgerOpenFile = async () => {
    try {
      const file = await pickFile();
      if (file) {
        const gpxData = await parseFile(file);
        await handleOpenFile(gpxData, file.name);
      }
    } catch (error) {
      console.error('Failed to open file from hamburger menu:', error instanceof Error ? error.message : String(error));
      // Could show error toast here
    }
  };

  // Render different modes
  const renderContent = () => {
    if (appMode === 'onboarding') {
      return <Onboarding onComplete={handleOnboardingComplete} />;
    }

    // For web without data, show file upload
    if (!isNative && !gpxData) {
      return <FileUpload onFileUpload={handleFileUpload} />;
    }

    // For native without data, show TrackView with zeroed stats
    if (isNative && !gpxData) {
      return (
        <div className="dashboard">
          <TabNavigation activeTab={activeTab} onTabChange={setActiveTab} />
          <div className="tab-content">
            <TrackView data={EMPTY_GPX_DATA} onRunSelect={handleRunSelect} />
          </div>
        </div>
      );
    }

    // At this point, gpxData must exist
    if (!gpxData) {
      return null;
    }

    return (
      <div className="dashboard">
        {activeTab !== 'run-detail' && (
          <TabNavigation activeTab={activeTab} onTabChange={setActiveTab} />
        )}
        <div className="tab-content">
          {activeTab === 'track' && (
            <TrackView data={gpxData} onRunSelect={handleRunSelect} />
          )}
          {activeTab === 'map' && (
            <MapView data={gpxData} selectedRun={selectedRun} onRunSelect={handleRunSelect} />
          )}
          {activeTab === 'analysis' && <AnalysisView data={gpxData} />}
          {activeTab === 'profile' && (
            <ProfileView data={gpxData} selectedRun={selectedRun} onRunSelect={handleRunSelectOnMap} />
          )}
          {activeTab === 'run-detail' && selectedRun && (
            <RunDetailView
              data={gpxData}
              run={selectedRun}
              onBack={handleBackFromRun}
              onViewOnMap={() => setActiveTab('map')}
            />
          )}
        </div>
      </div>
    );
  };

  const message = busy && appMode === 'recording' ? t('recording.saving')
    : pendingFinalization ? t('recording.saveFailed')
    : error === 'permissionDenied' ? t('recording.permissionDenied')
    : error === 'read-error' || error === 'invalid-data' || notice === 'unreadable' ? t('recording.unreadable')
    : error === 'checkpoint' ? t('recording.checkpointFailed')
    : error?.includes('battery') ? t('recording.battery')
    : error?.includes('GPS') ? t('recording.signal')
    : error ? t('recording.startFailed')
    : notice === 'exportFailed' ? t('recording.exportFailed')
    : notice === 'savedLocally' ? t('recording.savedLocally') : null;

  return (
    <div className="app">
      {/* Header - hidden during recording or on scroll down */}
      {appMode !== 'onboarding' && (
        <header className={`app-header ${headerHidden ? 'header-hidden' : ''}`}>
          <div className="header-content">
            <div className="header-top">
              <div className="logo">
                <span className="logo-icon">⛷️</span>
                <h1>{t('header.title')}</h1>
              </div>
              <HamburgerMenu onOpenFile={handleHamburgerOpenFile} />
            </div>
            {gpxData && !isRecording && (
              <div className="header-actions">
                <span className="file-name">{fileName}</span>
                <button className="reset-btn" onClick={handleReset}>
                  {t('header.newAnalysis')}
                </button>
              </div>
            )}
            {isRecording && (
              <div className="header-recording-indicator">
                <span className="recording-pulse-dot"></span>
                <span>{t('recording.recording')}</span>
              </div>
            )}
          </div>
        </header>
      )}

      <main className={`app-main ${appMode === 'onboarding' ? 'onboarding-mode' : ''}`}>
        {message && !showRecovery && (
          <div className="save-status" role={pendingFinalization || error ? 'alert' : 'status'}>
            {message}
            {error === 'invalid-data' && (
              <button onClick={async () => {
                if (!window.confirm(t('recovery.quarantine'))) return;
                try { await quarantineInvalid(); } catch { setNotice('unreadable'); }
                setShowRecovery(await checkForRecovery());
              }}>{t('recovery.quarantine')}</button>
            )}
            {pendingFinalization && <>
              <button disabled={busy} onClick={retrySaveRecording}>{t('recording.retrySave')}</button>
              <button disabled={busy} onClick={async () => {
                if (window.confirm(t('recording.confirmDiscard'))) {
                  await discardRecording();
                  handleReset();
                }
              }}>{t('recovery.discard')}</button>
            </>}
          </div>
        )}
        {renderContent()}
      </main>

      {/* Recovery Prompt Modal */}
      {showRecovery && (
        <RecoveryPrompt
          busy={busy}
          failed={resumeFailed}
          onResume={handleResumeRecovery}
          onDiscard={handleDiscardRecovery}
        />
      )}

      {/* Floating Record Button - only on native platforms */}
      {isNative && ready && !busy && !pendingFinalization && !showRecovery && appMode !== 'onboarding' && (
        <FloatingRecordButton
          onClick={isRecording ? stopRecording : handleStartRecording}
          isRecording={isRecording}
        />
      )}

      {!isNative && <Analytics />}
    </div>
  );
}

export default App;
