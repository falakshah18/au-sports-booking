import { downloadAuditExport } from '@/lib/api/endpoints';
import type { AuditParams, ExportFormat } from '@/lib/api/types';
import { saveFile } from '@/lib/saveFile';

/**
 * Activity log "Download spreadsheet" / "Download Excel": fetch the file for the current filters
 * through the shared client (cookie, session events: a 401 signs the user out) and save it with the
 * server's filename.
 */
export async function downloadAuditLog(params: AuditParams, format: ExportFormat): Promise<void> {
  saveFile(await downloadAuditExport(params, format));
}
