import { fallbackVault, preview, previewTrail } from '../lib/data.js';
import Dashboard from './dashboard.jsx';

export default function Page() {
  return <Dashboard market={preview} initialVault={fallbackVault} initialTrail={previewTrail} />;
}
