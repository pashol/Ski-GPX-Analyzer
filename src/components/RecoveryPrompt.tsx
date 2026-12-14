import React from 'react';
import './RecoveryPrompt.css';
import { useTranslation } from '../i18n';

interface RecoveryPromptProps {
  busy?: boolean;
  failed?: boolean;
  onResume: () => void;
  onDiscard: () => void;
}

export function RecoveryPrompt({ onResume, onDiscard, busy, failed }: RecoveryPromptProps) {
  const { t } = useTranslation();

  return (
    <div className="recovery-overlay">
      <div className="recovery-modal">
        <div className="recovery-icon">💾</div>
        <h2>{t('recovery.title')}</h2>
        <p>{t('recovery.description')}</p>
        
        {failed && <p role="alert">{t('recovery.resumeFailed')}</p>}
        <div className="recovery-actions">
          <button disabled={busy} className="recovery-resume" onClick={onResume}>
            {t('recovery.resume')}
          </button>
          <button disabled={busy} className="recovery-discard" onClick={onDiscard}>
            {t('recovery.discard')}
          </button>
        </div>
      </div>
    </div>
  );
}
