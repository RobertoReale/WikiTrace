// The dashboard page's entry point.

import { mountDashboard } from './app';
import { startRouter } from './router';
import { startTheme } from './theme';

startTheme();
startRouter();
const root = document.getElementById('app');
if (root) mountDashboard(root);
