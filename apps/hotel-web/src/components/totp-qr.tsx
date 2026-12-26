'use client';

import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

/**
 * The QR of an otpauth:// URI, drawn in the browser and never sent to a QR service: the URI holds the TOTP secret.
 * Same drawing as the owner's first-run setup (/aktivacija). Nothing is kept once the component is gone.
 */
export function TotpQr({ uri }: { uri: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toString(uri, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' })
      .then((svg) => {
        if (live) setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      })
      .catch(() => {
        if (live) setSrc(null);
      });
    return () => {
      live = false;
    };
  }, [uri]);
  return src ? <img className="qr" src={src} alt="QR kod za aplikaciju za autentifikaciju" width={220} height={220} /> : null;
}
