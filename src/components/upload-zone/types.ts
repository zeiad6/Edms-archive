export interface FileItem {
  id: string;
  file: File;
  preview: string;
  progress: number;
  done: boolean;
  documentId?: string;
  error?: string;
}
