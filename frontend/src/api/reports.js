// Phase 8 (FR17): report export. The preview itself is a plain GET
// (useFetch('/reports/:id', filters)); only the file download needs this.
import { downloadFile } from './download';

// Building a long PDF can take a few seconds on a big cohort.
const EXPORT_TIMEOUT_MS = 60000;

// Downloads the report as a file. format: 'pdf' | 'csv'.
export function downloadReport(id, format, filters = {}) {
  return downloadFile(`/reports/${id}/export`, `rj-${id}.${format}`, {
    params: { ...filters, format },
    timeout: EXPORT_TIMEOUT_MS,
  });
}
