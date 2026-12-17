export const localOperationsEnabled = () => process.env.CENTRAL_LOCAL_MODE === 'true';

// An ordinary linked publication works as a research-only companion by default.
export const cloudResearchRelayMode = () => process.env.CENTRAL_CLOUD_RESEARCH_RELAY === 'true' ? 'explicit' :
  process.env.CENTRAL_CLOUD_RESEARCH_RELAY === 'false' ? 'disabled' : 'auto';
export const cloudResearchRelayRequested = () => {
  if (localOperationsEnabled()) return false;
  const mode = cloudResearchRelayMode();
  if (mode === 'explicit') return true;
  if (mode === 'disabled') return false;
  // Do not silently convert an explicitly dedicated monitor, proxy or cloud worker.
  return !process.env.CENTRAL_OPERATIONS_URL?.trim() &&
    process.env.CENTRAL_CLOUD_MONITOR !== 'true' &&
    process.env.CENTRAL_CLOUD_OPERATIONS !== 'true' &&
    process.env.CENTRAL_CLOUD_OPENJARVIS !== 'true' &&
    process.env.CENTRAL_CLOUD_BATCHES !== 'true' &&
    process.env.CENTRAL_CLOUD_SENDS !== 'true' &&
    (process.env.CHANNEL_TEST_WORKER_KEY?.length ?? 0) >= 32;
};
export const cloudResearchRelayEnabled = () => cloudResearchRelayRequested() && !diagnosticMode() &&
  !process.env.CENTRAL_OPERATIONS_URL?.trim() && (process.env.CHANNEL_TEST_WORKER_KEY?.length ?? 0) >= 32;

export const cloudOperationsEnabled = () =>
  process.env.CENTRAL_LOCAL_MODE !== 'true' && !cloudResearchRelayRequested() && process.env.CENTRAL_CLOUD_OPERATIONS === 'true';

export const cloudBatchesEnabled = () => cloudOperationsEnabled() && process.env.CENTRAL_CLOUD_BATCHES === 'true';

export const cloudMonitorMode = () =>
  process.env.CENTRAL_LOCAL_MODE !== 'true' &&
  (process.env.CENTRAL_CLOUD_MONITOR === 'true' || cloudResearchRelayRequested()) &&
  !cloudOperationsEnabled();
export const diagnosticMode = () => process.env.CENTRAL_DIAGNOSTIC_MODE === 'true';
export const outboundEnabled = () => !diagnosticMode() && !cloudMonitorMode() &&
  (!cloudOperationsEnabled() || process.env.CENTRAL_CLOUD_SENDS === 'true');

export const cloudOpenJarvisEnabled = () =>
  process.env.CENTRAL_LOCAL_MODE !== 'true' && !diagnosticMode() && !cloudResearchRelayRequested() &&
  process.env.CENTRAL_CLOUD_OPENJARVIS === 'true' &&
  process.env.REQUIRE_ADMIN_AUTH === 'true' &&
  (process.env.OPENJARVIS_WORKER_KEY?.length ?? 0) >= 32;

export const openJarvisWorkerKey = () => process.env.CENTRAL_LOCAL_MODE === 'true'
  ? process.env.CHANNEL_TEST_WORKER_KEY || ''
  : (cloudOpenJarvisEnabled() ? process.env.OPENJARVIS_WORKER_KEY || '' : '');
