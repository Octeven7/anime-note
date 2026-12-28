import React from 'react';
import ReactDOM from 'react-dom/client';
import App, { ErrorBoundary } from './App';
import { silenceNativeTips } from './lib/nativeTips';
import { AccountProvider, useAccount } from './components/Account';
import { BangumiOperations } from './components/BangumiConnection';
import '@fontsource/zcool-kuaile/400.css';
import './styles.css';
import './theme.css';
import './pages.css';
import './detail.css';
import './recorder.css';
import './library.css';
import './schedule-data.css';
import './settings.css';
import './motion/motion.css';

function AccountApp() {
  const { generation } = useAccount();
  return (
    <BangumiOperations key={generation}>
      <App />
    </BangumiOperations>
  );
}

silenceNativeTips();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <AccountProvider>
        <AccountApp />
      </AccountProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
