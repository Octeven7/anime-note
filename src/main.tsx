import React from 'react';
import ReactDOM from 'react-dom/client';
import App, { ErrorBoundary } from './App';
import { silenceNativeTips } from './lib/nativeTips';
import { AccountProvider, useAccount } from './components/Account';
import { BangumiOperations } from './components/BangumiConnection';
import { WatchlistsProvider } from './watchlists/context';
import '@fontsource/zcool-kuaile/400.css';
import './styles.css';
import './theme.css';
import './pages.css';
import './detail.css';
import './recorder.css';
import './library.css';
import './schedule-data.css';
import './settings.css';
import './watchlists/watchlists.css';
import './backup/backup.css';
import './motion/motion.css';

function AccountApp() {
  const { generation } = useAccount();
  return (
    <BangumiOperations key={generation}>
      <WatchlistsProvider>
        <App />
      </WatchlistsProvider>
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
