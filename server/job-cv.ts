import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './data-directory.js';

const privateDir = () => path.join(DATA_DIR, 'empleo-privado');

export const jobCvPath = () => path.join(privateDir(), 'CV.pdf');

export function hasJobCv(): boolean {
  try {
    return fs.statSync(jobCvPath()).size > 0;
  } catch {
    return false;
  }
}
