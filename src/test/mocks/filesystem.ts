import { vi } from 'vitest';

export enum Directory {
  Documents = 'DOCUMENTS',
  Data = 'DATA',
  Cache = 'CACHE',
  External = 'EXTERNAL',
  ExternalStorage = 'EXTERNAL_STORAGE',
}

export enum Encoding {
  UTF8 = 'utf8',
  ASCII = 'ascii',
}

export class FilesystemMock {
  async rename(o: { from: string; to: string; directory?: Directory; toDirectory?: Directory }) {
    const key = `${o.directory}/${o.from}`;
    const file = this.files.get(key);
    const directory = o.toDirectory ?? o.directory;
    if (!file || !directory) throw new Error('Invalid rename source');
    this.files.set(`${directory}/${o.to}`, { ...file, directory });
    this.files.delete(key);
  }

  async getUri(o: { directory: Directory; path: string }) {
    return { uri: `file:///mock/${o.directory}/${o.path}` };
  }
  private files = new Map<string, { data: string; directory: Directory }>();

  async writeFile(options: {
    path: string;
    data: string;
    directory: Directory;
    encoding?: Encoding;
    recursive?: boolean;
  }): Promise<{ uri: string }> {
    const key = `${options.directory}/${options.path}`;
    this.files.set(key, { data: options.data, directory: options.directory });
    return { uri: `file:///mock/${options.directory}/${options.path}` };
  }

  async readFile(options: {
    path: string;
    directory: Directory;
    encoding?: Encoding;
  }): Promise<{ data: string }> {
    const key = `${options.directory}/${options.path}`;
    const file = this.files.get(key);
    if (!file) {
      throw new Error(`File not found: ${options.path}`);
    }
    return { data: file.data };
  }

  async deleteFile(options: {
    path: string;
    directory: Directory;
  }): Promise<void> {
    const key = `${options.directory}/${options.path}`;
    this.files.delete(key);
  }

  async mkdir(options: {
    path: string;
    directory: Directory;
    recursive?: boolean;
  }): Promise<void> {
    // No-op for mock
  }

  async readdir(options: {
    path: string;
    directory: Directory;
  }) {
    const prefix = `${options.directory}/${options.path}/`;
    const names = Array.from(this.files.keys())
      .filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length).split('/')[0]);
    const files = [...new Set(names)].map(name => ({
      name, type: this.files.has(prefix + name) ? 'file' : 'directory',
      size: this.files.get(prefix + name)?.data.length ?? 0, mtime: 0, uri: `file:///mock/${prefix}${name}`,
    }));
    return { files };
  }

  async stat(options: {
    path: string;
    directory: Directory;
  }): Promise<{ size: number; type: 'file' | 'directory' }> {
    const key = `${options.directory}/${options.path}`;
    const file = this.files.get(key);
    if (!file) {
      throw new Error(`File not found: ${options.path}`);
    }
    return { size: file.data.length, type: 'file' };
  }

  reset() {
    this.files.clear();
  }

  getStoredFiles(): Map<string, { data: string; directory: Directory }> {
    return new Map(this.files);
  }
}

export const filesystemMock = new FilesystemMock();

vi.mock('@capacitor/filesystem', () => ({
  Filesystem: filesystemMock,
  Directory,
  Encoding,
}));
