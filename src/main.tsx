import React from 'react';
import ReactDOM from 'react-dom/client';
import App, { ErrorBoundary } from './App';
import { AccountProvider } from './components/Account';
import '@fontsource/zcool-kuaile/400.css';
import './styles.css';
import './theme.css';
import './pages.css';
import './detail.css';
import './recorder.css';
import './library.css';
import './schedule-data.css';
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <AccountProvider>
        <App />
      </AccountProvider>
    </ErrorBoundary>
  </React.StrictMode>,
);
