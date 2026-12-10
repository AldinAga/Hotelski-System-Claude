'use client';

import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { fileProblem, galleryMessage } from '@/lib/gallery-messages';
import { PHOTO_MAX_BYTES, PHOTO_TYPES } from '@/lib/gallery-types';

interface Progress {
  index: number;
  total: number;
  name: string;
}

/**
 * Sends the chosen files one by one to POST /gallery/photos (raw body, the
 * file's own type). Shows which file is on its way and, at the end, why each
 * refused file was refused; the rest are uploaded either way.
 */
export function PhotoUpload({
  categoryId,
  disabled,
  onUploaded,
}: {
  categoryId: string;
  disabled: boolean;
  onUploaded: () => void | Promise<void>;
}) {
  const [progress, setProgress] = useState<Progress | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  async function upload(files: File[]) {
    const refused: string[] = [];
    setErrors([]);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setProgress({ index: i + 1, total: files.length, name: file.name });
      const problem = fileProblem(file, PHOTO_TYPES, PHOTO_MAX_BYTES);
      if (problem) {
        refused.push(`${file.name}: ${problem}`);
        continue;
      }
      try {
        await api(`/gallery/photos?categoryId=${encodeURIComponent(categoryId)}`, {
          method: 'POST',
          body: file,
          headers: { 'content-type': file.type },
        });
      } catch (err) {
        refused.push(`${file.name}: ${galleryMessage(err)}`);
      }
    }
    setProgress(null);
    setErrors(refused);
    if (inputRef.current) inputRef.current.value = '';
    await onUploaded();
  }

  return (
    <div className="stack">
      <label>
        Dodaj fotografije
        <input
          ref={inputRef}
          type="file"
          accept={PHOTO_TYPES.join(',')}
          multiple
          disabled={disabled || progress !== null}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) void upload(files);
          }}
        />
      </label>
      <p className="muted">
        JPEG, PNG ili WebP, najviše 20 MB i najmanje 480 piksela širine. Na sajt idu umanjene kopije bez lokacije i
        drugih podataka iz fotoaparata.
      </p>
      {progress && (
        <div role="status">
          <progress value={progress.index - 1} max={progress.total} aria-label="Napredak otpremanja" /> Otpremam{' '}
          {progress.index} od {progress.total}: {progress.name}
        </div>
      )}
      {errors.length > 0 && (
        <div role="alert" className="error">
          <p>Nisu otpremljene:</p>
          <ul>
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
