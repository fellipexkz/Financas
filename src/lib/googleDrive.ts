export const DRIVE_BACKUP_FOLDER_NAME = "Finanças - Backups";
const DRIVE_FILES_API = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files";

export interface DriveBackupFile {
  id: string;
  name: string;
  createdTime?: string;
}

export interface DriveUploadResult {
  fileId: string;
  fileName: string;
  folderId: string;
  backupFiles: DriveBackupFile[];
}

export class DriveAuthError extends Error {
  constructor(message = "Sessão do Google Drive expirada. Autorize novamente.") {
    super(message);
    this.name = "DriveAuthError";
  }
}

async function driveFetch(url: string, token: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers });
  if (response.status === 401) {
    throw new DriveAuthError();
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(detail ? `Erro no Google Drive (${response.status}): ${detail.slice(0, 160)}` : `Erro no Google Drive (${response.status}).`);
  }
  return response;
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** Finds or creates the dedicated "Finanças - Backups" folder using drive.file scope. */
export async function findOrCreateBackupFolder(token: string): Promise<string> {
  const query = `name = '${escapeDriveQueryValue(DRIVE_BACKUP_FOLDER_NAME)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const url = `${DRIVE_FILES_API}?q=${encodeURIComponent(query)}&fields=files(id,name)&pageSize=5`;
  const res = await driveFetch(url, token);
  const data = (await res.json()) as { files?: Array<{ id?: string }> };
  const existingId = data.files?.[0]?.id;
  if (existingId) return existingId;

  const createRes = await driveFetch(`${DRIVE_FILES_API}?fields=id`, token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: DRIVE_BACKUP_FOLDER_NAME,
      mimeType: "application/vnd.google-apps.folder"
    })
  });
  const created = (await createRes.json()) as { id?: string };
  if (!created.id) {
    throw new Error("Não foi possível criar a pasta de backups no Google Drive.");
  }
  return created.id;
}

export async function listDriveBackups(token: string, folderId: string): Promise<DriveBackupFile[]> {
  const query = `'${escapeDriveQueryValue(folderId)}' in parents and mimeType = 'application/json' and trashed = false`;
  const url = `${DRIVE_FILES_API}?q=${encodeURIComponent(query)}&orderBy=createdTime%20desc&fields=files(id,name,createdTime)&pageSize=50`;
  const res = await driveFetch(url, token);
  const data = (await res.json()) as { files?: DriveBackupFile[] };
  return Array.isArray(data.files) ? data.files : [];
}

/** Uploads a JSON backup via multipart REST upload to the "Finanças - Backups" folder. */
export async function uploadBackupToDrive(
  token: string,
  fileName: string,
  jsonContent: string
): Promise<DriveUploadResult> {
  const folderId = await findOrCreateBackupFolder(token);
  const boundary = `financas-backup-${Date.now().toString(36)}`;
  const metadata = JSON.stringify({
    name: fileName,
    mimeType: "application/json",
    parents: [folderId]
  });

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const uploadRes = await driveFetch(`${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id,name`, token, {
    method: "POST",
    headers: {
      "Content-Type": `multipart/related; boundary=${boundary}`
    },
    body
  });
  const uploaded = (await uploadRes.json()) as { id?: string; name?: string };
  if (!uploaded.id) {
    throw new Error("O Google Drive não confirmou o envio do backup.");
  }

  const backupFiles = await listDriveBackups(token, folderId).catch(() => []);
  return {
    fileId: uploaded.id,
    fileName: uploaded.name || fileName,
    folderId,
    backupFiles
  };
}

/** Deletes old Drive backup files. Must only be called after explicit user confirmation. */
export async function deleteDriveBackups(token: string, fileIds: string[]): Promise<number> {
  let deleted = 0;
  for (const fileId of fileIds) {
    if (!fileId) continue;
    await driveFetch(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}`, token, {
      method: "DELETE"
    });
    deleted += 1;
  }
  return deleted;
}
