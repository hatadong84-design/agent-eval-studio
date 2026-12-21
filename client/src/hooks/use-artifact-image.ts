import { useEffect, useState } from 'react';
import { axiosForBackend } from '@client/src/lib/http-client';

export type ArtifactImageSource = 'test';

export interface ArtifactImageState {
  url: string | null;
  failed: boolean;
  loading: boolean;
}

/** 拉取截图：服务端读本地存储文件流，前端转 Blob ObjectURL 回显 */
export function useArtifactImage(
  artifactId: string | null,
  _source: ArtifactImageSource = 'test',
): ArtifactImageState {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setUrl(null);
    setFailed(false);

    if (!artifactId) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    setLoading(true);

    axiosForBackend
      .get<Blob>(`/api/test/artifacts/${artifactId}/file`, {
        responseType: 'blob',
      })
      .then((response) => {
        if (cancelled) return;
        if (response.status === 403 || !(response.data instanceof Blob)) {
          setFailed(true);
          setLoading(false);
          return;
        }
        objectUrl = URL.createObjectURL(response.data);
        setUrl(objectUrl);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [artifactId]);

  return { url, failed, loading };
}
