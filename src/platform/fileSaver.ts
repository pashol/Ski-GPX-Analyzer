import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Capacitor } from '@capacitor/core';

const APP_FOLDER = 'SkiGPXAnalyzer';

export async function saveGPXFile(gpxContent: string, fileName: string): Promise<string> {
  try {
    // Optional public export, separate from the authoritative private session.
    const isAndroid = Capacitor.getPlatform() === 'android';
    const targetDirectory = isAndroid ? Directory.ExternalStorage : Directory.Documents;
    const savePath = isAndroid ? `Documents/${APP_FOLDER}/${fileName}` : `${APP_FOLDER}/${fileName}`;

    // Ensure subfolder exists
    try {
      const folderPath = isAndroid ? `Documents/${APP_FOLDER}` : APP_FOLDER;
      await Filesystem.mkdir({
        path: folderPath,
        directory: targetDirectory,
        recursive: true,
      });
    } catch (error) {
      // Folder may already exist
      console.log('[fileSaver] Folder creation skipped (may already exist):', error instanceof Error ? error.message : String(error));
    }

    // Write to public Documents (Android with MANAGE_EXTERNAL_STORAGE) or app-private Documents
    const result = await Filesystem.writeFile({
      path: savePath,
      data: gpxContent,
      directory: targetDirectory,
      encoding: Encoding.UTF8,
    });

    const location = isAndroid ? 'ExternalStorage (public Documents)' : 'Documents';
    console.log(`[fileSaver] GPX file saved to ${location}/${savePath}`);
    return result.uri;
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error('[fileSaver] Failed to save GPX file:', errorMsg);
    throw new Error(`Failed to save GPX file: ${errorMsg}`);
  }
}

function validatePath(path: string) {
  if (!path.split('/').every(part => /^[\w-][\w.-]*$/.test(part))) throw new Error('Invalid private path');
}

export async function readTempFile(fileName: string): Promise<string | null> {
  validatePath(fileName);
  try {
    const result = await Filesystem.readFile({
      path: `${APP_FOLDER}/${fileName}`,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    return result.data as string;
  } catch (error) {
    return null;
  }
}

// C5: Atomic autosave write — write to a .tmp file first, then rename to the real
//     file. If the app crashes mid-write, the real file remains intact (previous save).
export async function writeTempFile(fileName: string, content: string): Promise<void> {
  validatePath(fileName);
  const tmpFileName = `${fileName}.tmp`;

  // Ensure directory exists
  try {
    await Filesystem.mkdir({
      path: `${APP_FOLDER}/${fileName}`.split('/').slice(0, -1).join('/'),
      directory: Directory.Data,
      recursive: true,
    });
  } catch (error) {
    // Folder may already exist
  }

  // Write to temp file first
  await Filesystem.writeFile({
    path: `${APP_FOLDER}/${tmpFileName}`,
    data: content,
    directory: Directory.Data,
    encoding: Encoding.UTF8,
  });

  // Atomically replace the real file by renaming
  await Filesystem.rename({
    from: `${APP_FOLDER}/${tmpFileName}`,
    to: `${APP_FOLDER}/${fileName}`,
    directory: Directory.Data,
    toDirectory: Directory.Data,
  });
}

export async function deleteTempFile(fileName: string): Promise<void> {
  validatePath(fileName);
  try {
    await Filesystem.deleteFile({
      path: `${APP_FOLDER}/${fileName}`,
      directory: Directory.Data,
    });
  } catch (error) {
    // File may not exist
  }
}
